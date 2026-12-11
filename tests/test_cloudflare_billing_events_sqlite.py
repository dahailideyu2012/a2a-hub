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
            "FROM billing_provider_events WHERE tenant_id=? AND (?='' OR status=?) "
            "AND (?='' OR event_type=?) ORDER BY received_at ASC,id ASC LIMIT ?"
        )
        first = db.execute(sql, ("tenant-1", "applied", "applied", "invoice.paid", "invoice.paid", 3)).fetchall()
        visible = first[:2]
        assert [row["id"] for row in visible] == ["evt-002", "evt-003"]
        assert len(first) == 3
        cursor = visible[-1]["id"]
        cursor_row = db.execute(
            "SELECT id,received_at FROM billing_provider_events WHERE tenant_id=? AND id=? "
            "AND (?='' OR status=?) AND (?='' OR event_type=?) LIMIT 1",
            ("tenant-1", cursor, "applied", "applied", "invoice.paid", "invoice.paid"),
        ).fetchone()
        assert cursor_row is not None

        next_sql = (
            "SELECT id,provider,provider_event_id,event_type,status,received_at,processed_at,rejection_code "
            "FROM billing_provider_events WHERE tenant_id=? AND (?='' OR status=?) "
            "AND (?='' OR event_type=?) AND (received_at>? OR (received_at=? AND id>?)) "
            "ORDER BY received_at ASC,id ASC LIMIT ?"
        )
        second = db.execute(next_sql, (
            "tenant-1", "applied", "applied", "invoice.paid", "invoice.paid",
            cursor_row["received_at"], cursor_row["received_at"], cursor, 3,
        )).fetchall()
        assert [row["id"] for row in second] == ["evt-005"]
        assert all(row["id"] != "evt-006" for row in second)
        assert "payload_digest" not in visible[0].keys()
    finally:
        db.close()


def test_production_event_history_query_keeps_tenant_filter_and_safe_projection() -> None:
    source = (ROOT / "cloudflare" / "subscription-billing.js").read_text(encoding="utf-8")
    assert '"tenant_id=?"' in source
    assert "received_at>? OR (received_at=? AND id>?)" in source
    assert "ORDER BY received_at ASC,id ASC" in source
    assert "event_type=?" in source
    assert "status=?" in source
    projection = (
        "SELECT id,provider,provider_event_id,event_type,status,received_at,processed_at,rejection_code "
        "FROM billing_provider_events WHERE "
    )
    assert projection in source
    assert "payload_digest,raw_payload,signature" not in projection



def insert_invoice(db: sqlite3.Connection, invoice_id: str, tenant_id: str,
                   provider_invoice_id: str, amount_due: int = 100) -> None:
    db.execute(
        "INSERT INTO billing_invoices "
        "(id,tenant_id,subscription_id,provider,provider_invoice_id,invoice_number,status,currency,"
        "amount_due,amount_paid,period_start,period_end,issued_at,paid_at,created_at) "
        "VALUES(?,?,NULL,?,?,NULL,'open','USD',?,0,NULL,NULL,100,NULL,100)",
        (invoice_id, tenant_id, "stripe", provider_invoice_id, amount_due),
    )


def test_invoice_history_is_tenant_scoped_and_uses_stable_cursor_pages() -> None:
    db = make_db()
    try:
        insert_invoice(db, "inv-001", "tenant-1", "provider-inv-001")
        insert_invoice(db, "inv-002", "tenant-1", "provider-inv-002")
        insert_invoice(db, "inv-003", "tenant-1", "provider-inv-003")
        insert_invoice(db, "inv-004", "tenant-2", "provider-inv-004")

        first_sql = (
            "SELECT id,created_at FROM billing_invoices WHERE tenant_id=? "
            "ORDER BY created_at DESC,id DESC LIMIT ?"
        )
        first = db.execute(first_sql, ("tenant-1", 3)).fetchall()
        visible = first[:2]
        assert [row["id"] for row in visible] == ["inv-003", "inv-002"]
        assert len(first) == 3

        cursor = db.execute(
            "SELECT id,created_at FROM billing_invoices WHERE tenant_id=? AND id=? LIMIT 1",
            ("tenant-1", visible[-1]["id"]),
        ).fetchone()
        assert cursor is not None
        next_sql = (
            "SELECT id FROM billing_invoices WHERE tenant_id=? "
            "AND (created_at<? OR (created_at=? AND id<?)) "
            "ORDER BY created_at DESC,id DESC LIMIT ?"
        )
        second = db.execute(
            next_sql,
            ("tenant-1", cursor["created_at"], cursor["created_at"], cursor["id"], 3),
        ).fetchall()
        assert [row["id"] for row in second] == ["inv-001"]
        assert all(row["id"] != "inv-004" for row in second)
        assert "payload_digest" not in visible[0].keys()
    finally:
        db.close()


def test_production_invoice_history_query_is_tenant_scoped_and_projection_is_allowlisted() -> None:
    source = (ROOT / "cloudflare" / "subscription-billing.js").read_text(encoding="utf-8")
    projection = (
        "SELECT id,subscription_id,provider_invoice_id,invoice_number,status,currency,"
        "amount_due,amount_paid,period_start,period_end,issued_at,paid_at,created_at "
        "FROM billing_invoices WHERE tenant_id=? AND (created_at<? OR (created_at=? AND id<?)) "
        "ORDER BY created_at DESC,id DESC LIMIT ?"
    )
    assert projection in source
    assert "SELECT id,created_at FROM billing_invoices WHERE tenant_id=? AND id=? LIMIT 1" in source
    route = source.split('if(request.method==="GET"&&url.pathname==="/v1/billing/invoices"){', 1)[1]
    assert "keys.some(k=>url.searchParams.getAll(k).length!==1)" in route
    assert 'url.searchParams.has("after")&&url.searchParams.get("after")===""' in route



def test_invoice_history_sql_order_is_descending_and_cursor_is_exclusive() -> None:
    db = make_db()
    try:
        for invoice_id in ("inv-003", "inv-001", "inv-002"):
            insert_invoice(db, invoice_id, "tenant-1", "provider-" + invoice_id)
        source = (ROOT / "cloudflare" / "subscription-billing.js").read_text(encoding="utf-8")
        assert "ORDER BY created_at DESC,id DESC LIMIT ?" in source
        assert "created_at<? OR (created_at=? AND id<?)" in source
        rows = db.execute(
            "SELECT id FROM billing_invoices WHERE tenant_id=? ORDER BY created_at DESC,id DESC LIMIT ?",
            ("tenant-1", 4),
        ).fetchall()
        assert [row["id"] for row in rows] == ["inv-003", "inv-002", "inv-001"]
        next_page = db.execute(
            "SELECT id FROM billing_invoices WHERE tenant_id=? AND (created_at<? OR (created_at=? AND id<?)) "
            "ORDER BY created_at DESC,id DESC LIMIT ?",
            ("tenant-1", 100, 100, "inv-002", 4),
        ).fetchall()
        assert [row["id"] for row in next_page] == ["inv-001"]
    finally:
        db.close()
