"""SQLite behavioral tests for Cloudflare outbox lease fencing.""" 
from __future__ import annotations

import json
import re
import sqlite3
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = (
    "0001_commercial_core.sql",
    "0002_delivery_outbox.sql",
    "0003_a2a_tasks.sql",
    "0004_task_outbox.sql",
    "0005_api_rate_limits.sql",
    "0006_outbox_lease_fencing.sql",
    "0007_task_execution_leases.sql",
)


def sql_statements(path: Path) -> list[str]:
    source = path.read_text(encoding="utf-8")
    literals = re.findall(r'db\.prepare\(\s*("(?:\\.|[^"\\])*")\s*\)', source)
    return [json.loads(value) for value in literals]


def find_sql(path: str, predicate) -> str:
    statements = sql_statements(ROOT / "cloudflare" / path)
    for statement in statements:
        if predicate(statement):
            return statement
    raise AssertionError(f"production SQL not found in {path}")


def initialize(db: sqlite3.Connection) -> None:
    db.execute("PRAGMA foreign_keys=ON")
    for name in MIGRATIONS:
        db.executescript((ROOT / "cloudflare" / "migrations" / name).read_text(encoding="utf-8"))
    now = 1_700_000_000
    db.execute("INSERT INTO tenants(id,slug,display_name,status,plan_code,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
               ("tenant-1","tenant-1","Tenant 1","active","free",now,now))
    db.execute("INSERT INTO agents(id,tenant_id,external_id,display_name,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
               ("agent-1","tenant-1","agent-1","Agent 1","active",now,now))
    db.execute("INSERT INTO messages(id,tenant_id,conversation_id,sender_agent_id,idempotency_key,payload_json,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
               ("message-1","tenant-1","conversation-1","agent-1","message-key","{}","queued",now,now))
    db.execute("INSERT INTO a2a_tasks(id,tenant_id,context_id,initiator_agent_id,idempotency_key,status,task_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
               ("task-1","tenant-1","context-1","agent-1","task-key","submitted","{}",now,now))
    db.execute("INSERT INTO delivery_outbox(id,tenant_id,message_id,payload_json,status,attempts,next_attempt_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
               ("delivery-1","tenant-1","message-1","{}","pending",0,now,now,now))
    db.execute("INSERT INTO task_outbox(id,tenant_id,task_id,payload_json,status,attempts,next_attempt_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
               ("task-outbox-1","tenant-1","task-1","{}","pending",0,now,now,now))


def claim_sql(table: str) -> str:
    return find_sql("task-queue.js" if table == "task_outbox" else "delivery-queue.js",
                    lambda s: s.startswith(f"UPDATE {table} SET status='dispatching'"))


def finish_sql(table: str) -> str:
    return find_sql("task-queue.js" if table == "task_outbox" else "delivery-queue.js",
                    lambda s: s.startswith(f"UPDATE {table} SET status='dispatched'") and "lease_token=?" in s)


def retry_sql(table: str) -> str:
    return find_sql("task-queue.js" if table == "task_outbox" else "delivery-queue.js",
                    lambda s: s.startswith(f"UPDATE {table} SET status=?") and "lease_token=?" in s)


@pytest.mark.parametrize("table", ["delivery_outbox", "task_outbox"])
def test_expired_lease_gets_new_token_and_stale_success_is_fenced(table: str) -> None:
    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    try:
        initialize(db)
        claim = claim_sql(table)
        first_now = 1_700_000_000
        first = db.execute(claim, (first_now + 120, first_now, first_now, first_now, 10)).fetchall()
        assert len(first) == 1
        old_token = first[0]["lease_token"]
        assert old_token and len(old_token) == 32

        second_now = first_now + 121
        second = db.execute(claim, (second_now + 120, second_now, second_now, second_now, 10)).fetchall()
        assert len(second) == 1
        new_token = second[0]["lease_token"]
        assert new_token and new_token != old_token

        stale = db.execute(finish_sql(table), (second_now, second_now, first[0]["id"], old_token))
        assert stale.rowcount == 0
        current = db.execute(finish_sql(table), (second_now, second_now, first[0]["id"], new_token))
        assert current.rowcount == 1
        row = db.execute(f"SELECT status,lease_token,lease_until FROM {table} WHERE id=?", (first[0]["id"],)).fetchone()
        assert row["status"] == "dispatched"
        assert row["lease_token"] is None
        assert row["lease_until"] is None
    finally:
        db.close()


@pytest.mark.parametrize("table", ["delivery_outbox", "task_outbox"])
def test_stale_failure_cannot_requeue_a_newer_lease(table: str) -> None:
    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    try:
        initialize(db)
        claim = claim_sql(table)
        first_now = 1_700_000_000
        first = db.execute(claim, (first_now + 120, first_now, first_now, first_now, 10)).fetchall()
        old_token = first[0]["lease_token"]
        second_now = first_now + 121
        second = db.execute(claim, (second_now + 120, second_now, second_now, second_now, 10)).fetchall()
        new_token = second[0]["lease_token"]

        if table == "task_outbox":
            args = ("pending", second_now + 8, "send_failed", second_now, first[0]["id"], old_token)
        else:
            args = ("pending", 2, second_now + 8, "send_failed", second_now, first[0]["id"], old_token)
        stale = db.execute(retry_sql(table), args)
        assert stale.rowcount == 0
        row = db.execute(f"SELECT status,lease_token,lease_until FROM {table} WHERE id=?", (first[0]["id"],)).fetchone()
        assert row["status"] == "dispatching"
        assert row["lease_token"] == new_token
        assert row["lease_until"] == second_now + 120
    finally:
        db.close()
