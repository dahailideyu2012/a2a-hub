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
MIGRATION = ROOT / "cloudflare" / "migrations" / "0001_commercial_core.sql"
NOW = 1764547200
LIMIT = 1000


def reservation_sql() -> str:
    source = SOURCE.read_text(encoding="utf-8")
    match = re.search(
        r'const statement = db\.prepare\(\s*("(?:\\.|[^"\\])*")\s*\)\.bind\(',
        source,
        re.DOTALL,
    )
    assert match, "prepareUsageReservation SQL literal was not found"
    return json.loads(match.group(1))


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
        db.executescript(MIGRATION.read_text(encoding="utf-8"))
        db.execute(
            "INSERT INTO tenants(id,slug,display_name,status,plan_code,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
            ("tenant-1", "tenant-1", "Tenant One", "active", "free", NOW, NOW),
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

        db = connect(handle.name)
        try:
            used = db.execute(
                "SELECT COALESCE(SUM(units),0) FROM usage_events WHERE tenant_id=? AND occurred_at>=?",
                ("tenant-1", period_start(NOW)),
            ).fetchone()[0]
            assert sorted(results) == [0, 1]
            assert used == LIMIT
        finally:
            db.close()
