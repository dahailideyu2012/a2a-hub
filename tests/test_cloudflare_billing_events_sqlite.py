"""SQLite contract tests for the billing provider event ledger and history query."""
from __future__ import annotations

import sqlite3
import re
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

        sql = (
            "SELECT id,subscription_id,provider_invoice_id,invoice_number,status,currency,"
            "amount_due,amount_paid,period_start,period_end,issued_at,paid_at,created_at "
            "FROM billing_invoices WHERE tenant_id=? AND id>? ORDER BY id ASC LIMIT ?"
        )
        first = db.execute(sql, ("tenant-1", "", 3)).fetchall()
        visible = first[:2]
        assert [row["id"] for row in visible] == ["inv-001", "inv-002"]
        assert len(first) == 3
        second = db.execute(sql, ("tenant-1", visible[-1]["id"], 3)).fetchall()
        assert [row["id"] for row in second] == ["inv-003"]
        assert all(row["id"] != "inv-004" for row in second)
        assert "payload_digest" not in visible[0].keys()
    finally:
        db.close()


def test_production_invoice_history_query_is_tenant_scoped_and_projection_is_allowlisted() -> None:
    source = (ROOT / "cloudflare" / "subscription-billing.js").read_text(encoding="utf-8")
    projection = (
        "SELECT id,subscription_id,provider_invoice_id,invoice_number,status,currency,"
        "amount_due,amount_paid,period_start,period_end,issued_at,paid_at,created_at "
        "FROM billing_invoices WHERE tenant_id=? AND id>? ORDER BY id ASC LIMIT ?"
    )
    assert projection in source
    route = source.split('if(request.method==="GET"&&url.pathname==="/v1/billing/invoices"){', 1)[1]
    assert "keys.some(k=>url.searchParams.getAll(k).length!==1)" in route
    assert 'url.searchParams.has("after")&&url.searchParams.get("after")===""' in route



def test_invoice_history_sql_order_is_ascending_and_cursor_is_exclusive() -> None:
    db = make_db()
    try:
        for invoice_id in ("inv-003", "inv-001", "inv-002"):
            insert_invoice(db, invoice_id, "tenant-1", "provider-" + invoice_id)
        source = (ROOT / "cloudflare" / "subscription-billing.js").read_text(encoding="utf-8")
        sql = source.split('db.prepare("SELECT id,subscription_id,provider_invoice_id', 1)[1].split('").bind(tenantId,after,limit+1)', 1)[0]
        assert "WHERE tenant_id=? AND id>? ORDER BY id ASC LIMIT ?" in sql
        rows = db.execute(
            "SELECT id FROM billing_invoices WHERE tenant_id=? AND id>? ORDER BY id ASC LIMIT ?",
            ("tenant-1", "", 4),
        ).fetchall()
        assert [row["id"] for row in rows] == ["inv-001", "inv-002", "inv-003"]
        next_page = db.execute(
            "SELECT id FROM billing_invoices WHERE tenant_id=? AND id>? ORDER BY id ASC LIMIT ?",
            ("tenant-1", "inv-001", 4),
        ).fetchall()
        assert [row["id"] for row in next_page] == ["inv-002", "inv-003"]
    finally:
        db.close()

def test_usage_quota_insert_sql_enforces_exact_boundary_and_active_tenant() -> None:
    db = make_db()
    try:
        source = (ROOT / "cloudflare" / "usage-metering.js").read_text(encoding="utf-8")
        match = re.search(r'"(INSERT INTO usage_events.*?DO NOTHING)"', source)
        assert match is not None, "production quota-guarded INSERT must remain a single SQL statement"
        sql = match.group(1)

        # 999/1000 used: an additional 2-unit reservation must be rejected.
        db.execute(
            "INSERT INTO usage_events(id,tenant_id,api_key_id,agent_id,event_type,units,request_id,occurred_at) "
            "VALUES(?,?,?,?,?,?,?,?)",
            ("usage-999", "tenant-1", None, None, "task.submitted", 999, "seed-999", 1764547200),
        )
        rejected = db.execute(
            sql,
            ("usage-over", None, None, "task.submitted", 2, "over-limit", 1764547201,
             "tenant-1", 1764547200, 2, 1000),
        )
        assert rejected.rowcount == 0
        assert db.execute(
            "SELECT COALESCE(SUM(units),0) FROM usage_events WHERE tenant_id=?",
            ("tenant-1",),
        ).fetchone()[0] == 999

        # 998/1000 used: exactly reaching the plan allowance is accepted.
        db.execute(
            "INSERT INTO usage_events(id,tenant_id,api_key_id,agent_id,event_type,units,request_id,occurred_at) "
            "VALUES(?,?,?,?,?,?,?,?)",
            ("usage-998", "tenant-2", None, None, "task.submitted", 998, "seed-998", 1764547200),
        )
        accepted = db.execute(
            sql,
            ("usage-at-limit", None, None, "task.submitted", 2, "at-limit", 1764547201,
             "tenant-2", 1764547200, 2, 1000),
        )
        assert accepted.rowcount == 1
        assert db.execute(
            "SELECT COALESCE(SUM(units),0) FROM usage_events WHERE tenant_id=?",
            ("tenant-2",),
        ).fetchone()[0] == 1000

        # Use a fresh tenant below quota so the active-status predicate is the
        # only reason this reservation is rejected (not the quota ceiling).
        db.execute(
            "INSERT INTO tenants(id,slug,display_name,status,plan_code,created_at,updated_at) "
            "VALUES(?,?,?,?,?,?,?)",
            ("tenant-3", "tenant-3", "tenant-3", "active", "free", 1, 1),
        )
        db.execute("UPDATE tenants SET status='suspended' WHERE id='tenant-3'")
        suspended = db.execute(
            sql,
            ("usage-suspended", None, None, "task.submitted", 1, "suspended", 1764547202,
             "tenant-3", 1764547200, 1, 1000),
        )
        assert suspended.rowcount == 0
    finally:
        db.close()


def test_usage_summary_query_hides_suspended_tenant() -> None:
    db = make_db()
    try:
        source = (ROOT / "cloudflare" / "usage-metering.js").read_text(encoding="utf-8")
        assert "WHERE t.id=? AND t.status='active' GROUP BY" in source
        db.execute("UPDATE tenants SET status='suspended' WHERE id='tenant-1'")
        row = db.execute(
            "SELECT t.plan_code,p.included_units,COALESCE(SUM(u.units),0) AS used "
            "FROM tenants t LEFT JOIN plan_catalog p ON p.plan_code=t.plan_code AND p.active=1 "
            "LEFT JOIN usage_events u ON u.tenant_id=t.id AND u.occurred_at>=? "
            "WHERE t.id=? AND t.status='active' GROUP BY t.id,t.plan_code,p.included_units",
            (1764547200, "tenant-1"),
        ).fetchone()
        assert row is None
    finally:
        db.close()



def test_subscription_update_changes_fence_blocks_write_after_zero_change_statement() -> None:
    db = make_db()
    try:
        db.execute(
            "INSERT INTO subscriptions "
            "(id,tenant_id,plan_code,status,provider,provider_subscription_id,current_period_start,"
            "current_period_end,cancel_at_period_end,canceled_at,created_at,updated_at) "
            "VALUES('sub-1','tenant-1','free','active','stripe','sub-provider-1',100,200,0,NULL,1,1)"
        )
        source = (ROOT / "cloudflare" / "subscription-billing.js").read_text(encoding="utf-8")
        match = re.search(r'db\.prepare\("(UPDATE subscriptions SET .*?)"\)\s*\.bind', source)
        assert match is not None, "production subscription update statement must be present"
        sql = match.group(1)
        assert "AND changes()=1" in sql
        args = ("pro", "past_due", 100, 200, 0, None, 150,
                "tenant-1", "sub-1", "active", "tenant-1")

        # A preceding statement that changed zero rows must fence the subscription update.
        db.execute("UPDATE tenants SET updated_at=updated_at WHERE id='missing-tenant'")
        blocked = db.execute(sql, args)
        assert blocked.rowcount == 0
        row = db.execute(
            "SELECT plan_code,status FROM subscriptions WHERE id='sub-1'"
        ).fetchone()
        assert tuple(row) == ("free", "active")

        # A preceding successful write permits the guarded update.
        db.execute("UPDATE tenants SET updated_at=updated_at+1 WHERE id='tenant-1'")
        applied = db.execute(sql, args)
        assert applied.rowcount == 1
        row = db.execute(
            "SELECT plan_code,status FROM subscriptions WHERE id='sub-1'"
        ).fetchone()
        assert tuple(row) == ("pro", "past_due")
    finally:
        db.close()
