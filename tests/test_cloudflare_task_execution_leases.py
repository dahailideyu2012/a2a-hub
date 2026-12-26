"""SQLite behavioral tests for fenced Agent task execution leases."""
from __future__ import annotations

import json
import re
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = (
    "0001_commercial_core.sql",
    "0002_delivery_outbox.sql",
    "0003_a2a_tasks.sql",
    "0004_task_outbox.sql",
    "0005_api_rate_limits.sql",
    "0006_outbox_lease_fencing.sql",
    "0007_task_execution_leases.sql",
    "0014_task_execution_lease_fencing.sql",
)


def statements(path: str) -> list[str]:
    source = (ROOT / "cloudflare" / path).read_text(encoding="utf-8")
    literals = re.findall(r'db\.prepare\(\s*("(?:\\.|[^"\\])*")\s*\)', source)
    return [json.loads(value) for value in literals]


def find_sql(path: str, predicate) -> str:
    for sql in statements(path):
        if predicate(sql):
            return sql
    raise AssertionError(f"production SQL not found in {path}")


def database() -> sqlite3.Connection:
    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    for migration in MIGRATIONS:
        db.executescript((ROOT / "cloudflare" / "migrations" / migration).read_text(encoding="utf-8"))
    now = 1_700_000_000
    db.execute(
        "INSERT INTO tenants(id,slug,display_name,status,plan_code,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
        ("tenant-1", "tenant-1", "Tenant 1", "active", "free", now, now),
    )
    db.execute(
        "INSERT INTO agents(id,tenant_id,external_id,display_name,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
        ("agent-1", "tenant-1", "agent-1", "Agent 1", "active", now, now),
    )
    db.execute(
        "INSERT INTO a2a_tasks(id,tenant_id,context_id,initiator_agent_id,target_agent_id,idempotency_key,status,task_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
        ("task-1", "tenant-1", "ctx-1", "agent-1", "agent-1", "key-1", "submitted", "{}", now, now),
    )
    db.execute(
        "INSERT INTO task_outbox(id,tenant_id,task_id,payload_json,status,attempts,next_attempt_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
        ("outbox-1", "tenant-1", "task-1", "{}", "dispatched", 1, now, now, now),
    )
    return db


def claim_sql() -> str:
    return find_sql("task-execution-lease-store.js", lambda sql: sql.startswith("UPDATE a2a_tasks SET status='working'"))


def recovery_sql() -> str:
    return find_sql("task-queue.js", lambda sql: sql.startswith("UPDATE a2a_tasks SET status=CASE"))


def requeue_sql() -> str:
    return find_sql("task-queue.js", lambda sql: sql.startswith("UPDATE task_outbox SET status='pending'"))


def exhausted_sql() -> str:
    return find_sql("task-queue.js", lambda sql: sql.startswith("UPDATE task_outbox SET status='dead'"))


def test_migration_adds_execution_lease_columns_and_index() -> None:
    db = database()
    try:
        columns = {row["name"] for row in db.execute("PRAGMA table_info(a2a_tasks)")}
        assert {"execution_attempts", "execution_lease_until", "execution_lease_token"} <= columns
        indexes = {row["name"] for row in db.execute("PRAGMA index_list(a2a_tasks)")}
        assert "idx_a2a_tasks_execution_lease" in indexes
    finally:
        db.close()


def test_task_execution_claim_is_exclusive_and_stale_worker_is_fenced() -> None:
    db = database()
    try:
        claim = claim_sql()
        now = 1_700_000_000
        first = db.execute(
            claim,
            ("a" * 32, now + 900, now + 900, now + 120, now + 900, now + 900,
             now, "tenant-1", "task-1", now, now),
        ).fetchone()
        assert first and first["execution_lease_generation"] == 1
        old_token = first["execution_lease_token"]

        concurrent = db.execute(
            claim,
            ("b" * 32, now + 901, now + 901, now + 121, now + 901, now + 901,
             now + 1, "tenant-1", "task-1", now + 1, now + 1),
        ).fetchone()
        assert concurrent is None

        reclaimed = db.execute(
            claim,
            ("c" * 32, now + 1021, now + 1021, now + 241, now + 1021, now + 1021,
             now + 121, "tenant-1", "task-1", now + 121, now + 121),
        ).fetchone()
        assert reclaimed and reclaimed["execution_lease_generation"] == 2
        new_token = reclaimed["execution_lease_token"]
        finish = find_sql(
            "task-execution-lease-store.js",
            lambda sql: sql.startswith("UPDATE a2a_tasks SET status='completed'"),
        )
        assert db.execute(
            finish, ("{}", now + 122, now + 122, "tenant-1", "task-1", old_token, 1, now + 122)
        ).fetchone() is None
        assert db.execute(
            finish, ("{}", now + 122, now + 122, "tenant-1", "task-1", new_token, 2, now + 122)
        ).fetchone() is not None
        row = db.execute("SELECT status,execution_lease_token FROM a2a_tasks WHERE id='task-1'").fetchone()
        assert tuple(row) == ("completed", None)
    finally:
        db.close()


def test_expired_execution_lease_resets_task_and_requeues_existing_outbox() -> None:
    db = database()
    try:
        now = 1_700_000_200
        db.execute(
            "UPDATE a2a_tasks SET status='working',execution_attempts=2,execution_lease_until=?,execution_lease_token='old' WHERE id='task-1'",
            (now - 1,),
        )
        expired = db.execute(recovery_sql(), (8, now, 8, now, now, 50)).fetchall()
        assert len(expired) == 1
        assert expired[0]["status"] == "submitted"
        db.execute(requeue_sql(), (now, now, now))
        task = db.execute("SELECT status,execution_lease_token FROM a2a_tasks WHERE id='task-1'").fetchone()
        outbox = db.execute("SELECT status,attempts,next_attempt_at FROM task_outbox WHERE id='outbox-1'").fetchone()
        assert tuple(task) == ("submitted", None)
        assert tuple(outbox) == ("pending", 0, now)
    finally:
        db.close()


def test_execution_attempt_ceiling_fails_task_and_dead_letters_outbox() -> None:
    db = database()
    try:
        now = 1_700_000_300
        db.execute(
            "UPDATE a2a_tasks SET status='working',execution_attempts=8,execution_lease_until=?,execution_lease_token='old' WHERE id='task-1'",
            (now - 1,),
        )
        expired = db.execute(recovery_sql(), (8, now, 8, now, now, 50)).fetchall()
        assert len(expired) == 1
        assert expired[0]["status"] == "failed"
        db.execute(exhausted_sql(), (now, now))
        task = db.execute("SELECT status,completed_at FROM a2a_tasks WHERE id='task-1'").fetchone()
        outbox = db.execute("SELECT status,last_error_code FROM task_outbox WHERE id='outbox-1'").fetchone()
        assert task["status"] == "failed"
        assert task["completed_at"] == now
        assert tuple(outbox) == ("dead", "task_execution_attempts_exhausted")
    finally:
        db.close()
