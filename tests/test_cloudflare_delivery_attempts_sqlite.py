"""SQLite behavioral coverage for the Cloudflare delivery-attempt audit path."""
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


def production_sql() -> list[str]:
    source = (ROOT / "cloudflare" / "delivery-queue.js").read_text(encoding="utf-8")
    literals = re.findall(r'db\.prepare\(\s*("(?:\\.|[^"\\])*")\s*\)', source)
    return [json.loads(value) for value in literals]


def find_sql(prefix: str) -> str:
    for statement in production_sql():
        if statement.startswith(prefix):
            return statement
    raise AssertionError(f"production SQL not found: {prefix}")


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
        "INSERT INTO messages(id,tenant_id,conversation_id,sender_agent_id,idempotency_key,payload_json,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
        ("message-1", "tenant-1", "conversation-1", "agent-1", "key-1", "{}", "queued", now, now),
    )
    return db


INSERT_ATTEMPT = find_sql("INSERT OR IGNORE INTO delivery_attempts")
FINISH_ATTEMPT = find_sql("UPDATE delivery_attempts SET status=?,error_code=?,finished_at=?")
MARK_DELIVERED = find_sql("UPDATE messages SET status='delivered'")
MARK_FAILED = find_sql("UPDATE messages SET status='failed'")


def insert_attempt(db: sqlite3.Connection, tenant: str, message: str, attempt_no: int) -> int:
    return db.execute(INSERT_ATTEMPT, ("attempt-" + str(attempt_no), attempt_no, 100, tenant, message)).rowcount


def finish_attempt(db: sqlite3.Connection, tenant: str, message: str, attempt_no: int, status: str, error: str | None = None) -> None:
    db.execute(FINISH_ATTEMPT, (status, error, 200, tenant, message, attempt_no))


def test_successful_delivery_is_audited_and_message_becomes_delivered() -> None:
    db = database()
    try:
        assert insert_attempt(db, "tenant-1", "message-1", 1) == 1
        finish_attempt(db, "tenant-1", "message-1", 1, "succeeded")
        db.execute(MARK_DELIVERED, (200, "tenant-1", "message-1"))
        attempt = db.execute("SELECT status,finished_at FROM delivery_attempts WHERE message_id=?", ("message-1",)).fetchone()
        message = db.execute("SELECT status FROM messages WHERE id=?", ("message-1",)).fetchone()
        assert tuple(attempt) == ("succeeded", 200)
        assert message["status"] == "delivered"
    finally:
        db.close()


def test_attempt_insert_is_tenant_scoped_and_idempotent() -> None:
    db = database()
    try:
        assert insert_attempt(db, "tenant-2", "message-1", 1) == 0
        assert insert_attempt(db, "tenant-1", "message-1", 1) == 1
        assert insert_attempt(db, "tenant-1", "message-1", 1) == 0
        count = db.execute("SELECT COUNT(*) FROM delivery_attempts").fetchone()[0]
        assert count == 1
    finally:
        db.close()


def test_permanent_delivery_failure_is_audited_and_marks_message_failed() -> None:
    db = database()
    try:
        assert insert_attempt(db, "tenant-1", "message-1", 1) == 1
        finish_attempt(db, "tenant-1", "message-1", 1, "permanent_failure", "handler_http_400")
        db.execute(MARK_FAILED, (200, "tenant-1", "message-1"))
        attempt = db.execute("SELECT status,error_code FROM delivery_attempts WHERE message_id=?", ("message-1",)).fetchone()
        message = db.execute("SELECT status FROM messages WHERE id=?", ("message-1",)).fetchone()
        assert tuple(attempt) == ("permanent_failure", "handler_http_400")
        assert message["status"] == "failed"
    finally:
        db.close()
