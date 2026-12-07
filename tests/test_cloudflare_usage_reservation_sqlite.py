"""Behavioral SQLite tests for the exact Cloudflare usage-reservation SQL.

The SQL is extracted from prepareUsageReservation() so this test executes the
production statement rather than a hand-maintained approximation.
"""
from __future__ import annotations

import json
import re
import sqlite3
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "cloudflare" / "usage-metering.js"
MIGRATIONS = [ROOT / "cloudflare" / "migrations" / name for name in ("0001_commercial_core.sql", "0002_delivery_outbox.sql", "0003_a2a_tasks.sql", "0004_task_outbox.sql", "0005_api_rate_limits.sql", "0006_outbox_lease_fencing.sql")]
TASK_SOURCE = ROOT / "cloudflare" / "a2a-task-api.js"
MESSAGE_SOURCE = ROOT / "cloudflare" / "message-api.js"
NOW = 1764547200
LIMIT = 1000


def extract_prepared_sql(source: str, marker: str) -> str:
    marker_index = source.index(marker)
    quote_index = source.index('"', marker_index + len("db.prepare("))
    match = re.match(r'"(?:\\.|[^"\\])*"', source[quote_index:])
    assert match, f"SQL literal not found after {marker}"
    return json.loads(match.group(0))


def reservation_sql() -> str:
    source = SOURCE.read_text(encoding="utf-8")
    marker = "const statement = db.prepare("
    marker_index = source.index(marker)
    quote_index = source.index('"', marker_index + len(marker))
    match = re.match(r'"(?:\\.|[^"\\])*"', source[quote_index:])
    assert match, "prepareUsageReservation SQL literal was not found"
    return json.loads(match.group(0))


def task_insert_sql() -> str:
    return extract_prepared_sql(TASK_SOURCE.read_text(encoding="utf-8"), 'db.prepare("INSERT OR IGNORE INTO a2a_tasks')


def task_outbox_sql() -> str:
    return extract_prepared_sql(TASK_SOURCE.read_text(encoding="utf-8"), 'db.prepare("INSERT INTO task_outbox')


def message_insert_sql() -> str:
    return extract_prepared_sql(MESSAGE_SOURCE.read_text(encoding="utf-8"), 'db.prepare("INSERT OR IGNORE INTO messages')


def delivery_outbox_sql() -> str:
    return extract_prepared_sql(MESSAGE_SOURCE.read_text(encoding="utf-8"), 'db.prepare("INSERT INTO delivery_outbox')


def period_start(timestamp: int) -> int:
    dt = datetime.fromtimestamp(timestamp, timezone.utc)
    return int(datetime(dt.year, dt.month, 1, tzinfo=timezone.utc).timestamp())


SQL = reservation_sql()


def connect(path: str) -> sqlite3.Connection:
    db = sqlite3.connect(path, timeout=10, isolation_level=None)
    db.execute("PRAGMA foreign_keys=ON")
    db.execute("PRAGMA busy_timeout=10000")
    return db


def initialize(path: str) -> None:
    db = connect(path)
    try:
        for migration in MIGRATIONS:
            db.executescript(migration.read_text(encoding="utf-8"))
        db.execute(
            "INSERT INTO tenants(id,slug,display_name,status,plan_code,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
            ("tenant-1", "tenant-1", "Tenant One", "active", "free", NOW, NOW),
        )
        db.execute(
            "INSERT INTO agents(id,tenant_id,external_id,display_name,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
            ("agent-1", "tenant-1", "agent-1", "Agent One", "active", NOW, NOW),
        )
        db.execute(
            "INSERT INTO usage_events(id,tenant_id,event_type,units,request_id,occurred_at) VALUES(?,?,?,?,?,?)",
            ("seed-usage", "tenant-1", "message.accepted", LIMIT - 1, "seed-request", NOW),
        )
    finally:
        db.close()


def bind_values(request_id: str, event_id: str) -> tuple:
    return (
        event_id, None, None, "message.accepted", 1, request_id, NOW,
        "tenant-1", period_start(NOW), 1, LIMIT,
    )


def test_sqlite_enforces_exact_quota_boundary() -> None:
    with tempfile.TemporaryDirectory() as directory:
        db_path = str(Path(directory) / "quota.sqlite")
        initialize(db_path)
        db = connect(db_path)
        try:
            accepted = db.execute(SQL, bind_values("request-at-limit", "usage-at-limit")).rowcount
            denied = db.execute(SQL, bind_values("request-over-limit", "usage-over-limit")).rowcount
            used = db.execute(
                "SELECT COALESCE(SUM(units),0) FROM usage_events WHERE tenant_id=? AND occurred_at>=?",
                ("tenant-1", period_start(NOW)),
            ).fetchone()[0]
            assert accepted == 1
            assert denied == 0
            assert used == LIMIT
        finally:
            db.close()


def test_sqlite_serializes_concurrent_requests_for_last_quota_unit() -> None:
    with tempfile.TemporaryDirectory() as directory:
        db_path = str(Path(directory) / "quota.sqlite")
        initialize(db_path)
        barrier = threading.Barrier(2)

        def reserve(index: int) -> int:
            db = connect(db_path)
            try:
                barrier.wait(timeout=5)
                db.execute("BEGIN IMMEDIATE")
                changed = db.execute(
                    SQL,
                    bind_values(f"race-request-{index}", f"race-usage-{index}"),
                ).rowcount
                db.commit()
                return changed
            except BaseException:
                if db.in_transaction:
                    db.rollback()
                raise
            finally:
                db.close()

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(reserve, (1, 2)))

        db = connect(db_path)
        try:
            used = db.execute(
                "SELECT COALESCE(SUM(units),0) FROM usage_events WHERE tenant_id=? AND occurred_at>=?",
                ("tenant-1", period_start(NOW)),
            ).fetchone()[0]
            assert sorted(results) == [0, 1]
            assert used == LIMIT
        finally:
            db.close()


def test_quota_denial_leaves_no_task_message_or_outbox_rows() -> None:
    with tempfile.TemporaryDirectory() as directory:
        db_path = str(Path(directory) / "quota.sqlite")
        initialize(db_path)
        db = connect(db_path)
        try:
            # Fill the final unit before attempting either product write.
            db.execute(
                "INSERT INTO usage_events(id,tenant_id,event_type,units,request_id,occurred_at) VALUES(?,?,?,?,?,?)",
                ("fill-usage", "tenant-1", "message.accepted", 1, "fill-request", NOW),
            )
            task_request = "task:denied-task"
            task_reservation = bind_values(task_request, "denied-task-usage")
            message_request = "message:denied-message"
            message_reservation = bind_values(message_request, "denied-message-usage")

            db.execute("BEGIN IMMEDIATE")
            db.execute(SQL, task_reservation)
            task_changed = db.execute(
                task_insert_sql(),
                ("task-denied", "tenant-1", "ctx-1", "agent-1", None, "denied-task", "{}", NOW, NOW,
                 "tenant-1", task_request, "task.submitted", 1, None, "agent-1"),
            ).rowcount
            task_outbox_changed = db.execute(
                task_outbox_sql(),
                ("task-outbox-denied", NOW, NOW, NOW, "tenant-1", "denied-task"),
            ).rowcount

            db.execute(SQL, message_reservation)
            message_changed = db.execute(
                message_insert_sql(),
                ("message-denied", "tenant-1", "conversation-1", "agent-1", None, "denied-message", "{}", NOW, NOW,
                 "tenant-1", message_request, "message.accepted", 1, None, "agent-1"),
            ).rowcount
            delivery_outbox_changed = db.execute(
                delivery_outbox_sql(),
                ("delivery-outbox-denied", "{}", NOW, NOW, NOW, "tenant-1", "denied-message"),
            ).rowcount
            db.commit()

            assert task_changed == 0
            assert task_outbox_changed == 0
            assert message_changed == 0
            assert delivery_outbox_changed == 0
            for table in ("a2a_tasks", "task_outbox", "messages", "delivery_outbox"):
                count = db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
                assert count == 0, f"{table} retained rows after quota denial"
        finally:
            if db.in_transaction:
                db.rollback()
            db.close()
