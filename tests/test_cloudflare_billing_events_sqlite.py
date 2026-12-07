"""SQLite contract tests for the billing provider event ledger and history query."""
from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = sorted((ROOT / "cloudflare" / "migrations").glob("*.sql"))


def make_db() -> sqlite3.Connection:
    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    for migration in MIGRATIONS:
        db.executescript(migration.read_text(encoding="utf-8"))
    for tenant_id in ("tenant-1", "tenant-2"):
        db.execute(
            "INSERT INTO tenants(id,slug,display_name,status,plan_code,created_at,updated_at) "
            "VALUES(?,?,?,?,?,?,?)",
            (tenant_id, tenant_id, tenant_id, "active", "free", 1, 1),
        )
    return db


def insert_event(db: sqlite3.Connection, event_id: str, tenant_id: str,
                 provider_event_id: str, event_type: str, status: str) -> None:
    db.execute(
        "INSERT INTO billing_provider_events "
        "(id,provider,provider_event_id,tenant_id,event_type,payload_digest,status,received_at,processed_at,rejection_code) "
        "VALUES(?,?,?,?,?,?,?,?,?,?)",
        (event_id, "stripe", provider_event_id, tenant_id, event_type,
         "a" * 64, status, 100, 101 if status != "pending" else None,
         "invalid_state" if status == "rejected" else None),
    )


def test_migration_supports_all_provider_event_terminal_states_and_tenant_fk() -> None:
    db = make_db()
    try:
        insert_event(db, "evt-001", "tenant-1", "provider-001", "invoice.paid", "pending")
        insert_event(db, "evt-002", "tenant-1", "provider-002", "invoice.paid", "applied")
        insert_event(db, "evt-003", "tenant-1", "provider-003", "invoice.failed", "rejected")
        rows = db.execute(
            "SELECT status,processed_at,rejection_code FROM billing_provider_events "
            "WHERE tenant_id=? ORDER BY id",
            ("tenant-1",),
        ).fetchall()
        assert [row["status"] for row in rows] == ["pending", "applied", "rejected"]
        assert rows[0]["processed_at"] is None
        assert rows[2]["rejection_code"] == "invalid_state"
        with pytest.raises(sqlite3.IntegrityError):
            insert_event(db, "evt-bad", "missing-tenant", "provider-bad", "invoice.paid", "pending")
        with pytest.raises(sqlite3.IntegrityError):
            insert_event(db, "evt-invalid", "tenant-1", "provider-invalid", "invoice.paid", "unknown")
    finally:
        db.close()


def test_provider_event_identity_is_unique_across_tenants() -> None:
    db = make_db()
    try:
        insert_event(db, "evt-001", "tenant-1", "provider-shared", "invoice.paid", "applied")
        with pytest.raises(sqlite3.IntegrityError):
            insert_event(db, "evt-002", "tenant-2", "provider-shared", "invoice.paid", "applied")
    finally:
        db.close()


def test_tenant_scoped_filtered_cursor_pagination_filters_before_limit() -> None:
    db = make_db()
    try:
        insert_event(db, "evt-001", "tenant-1", "provider-001", "invoice.paid", "pending")
        insert_event(db, "evt-002", "tenant-1", "provider-002", "invoice.paid", "applied")
        insert_event(db, "evt-003", "tenant-1", "provider-003", "invoice.paid", "applied")
        insert_event(db, "evt-004", "tenant-1", "provider-004", "invoice.failed", "rejected")
        insert_event(db, "evt-005", "tenant-1", "provider-005", "invoice.paid", "applied")
        insert_event(db, "evt-006", "tenant-2", "provider-006", "invoice.paid", "applied")

        sql = (
            "SELECT id,provider,provider_event_id,event_type,status,received_at,processed_at,rejection_code "
            "FROM billing_provider_events WHERE tenant_id=? AND id>? AND status=? AND event_type=? "
            "ORDER BY id ASC LIMIT ?"
        )
        first = db.execute(sql, ("tenant-1", "", "applied", "invoice.paid", 3)).fetchall()
        visible = first[:2]
        assert [row["id"] for row in visible] == ["evt-002", "evt-003"]
        assert len(first) == 3
        cursor = visible[-1]["id"]

        second = db.execute(sql, ("tenant-1", cursor, "applied", "invoice.paid", 3)).fetchall()
        assert [row["id"] for row in second] == ["evt-005"]
        assert all(row["id"] != "evt-006" for row in second)
        assert "payload_digest" not in visible[0].keys()
    finally:
        db.close()


def test_production_event_history_query_keeps_tenant_filter_and_safe_projection() -> None:
    source = (ROOT / "cloudflare" / "subscription-billing.js").read_text(encoding="utf-8")
    assert '"tenant_id=?"' in source
    assert '"id>?"' in source
    assert "clauses.push(\"status=?\")" in source
    assert "clauses.push(\"event_type=?\")" in source
    projection = (
        "SELECT id,provider,provider_event_id,event_type,status,received_at,processed_at,rejection_code "
        "FROM billing_provider_events WHERE "
    )
    assert projection in source
    assert "payload_digest,raw_payload,signature" not in projection
