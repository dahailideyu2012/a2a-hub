from pathlib import Path
import sqlite3

ROOT = Path(__file__).resolve().parents[1]


def database():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    for migration in sorted((ROOT / "cloudflare" / "migrations").glob("*.sql")):
        db.executescript(migration.read_text(encoding="utf-8"))
    return db


def test_invoice_event_order_column_is_nullable_compatible_for_existing_rows():
    db = database()
    columns = {row[1] for row in db.execute("PRAGMA table_info(billing_invoices)")}
    assert "provider_event_created_at" in columns
    assert db.execute("SELECT provider_event_created_at FROM billing_invoices").fetchall() == []


def test_stale_invoice_snapshot_upsert_is_fenced_by_provider_timestamp():
    db = database()
    db.execute("INSERT INTO tenants(id,slug,display_name,created_at,updated_at) VALUES(?,?,?,?,?)",
               ("tenant-a", "tenant-a", "Tenant A", 1, 1))
    db.execute("""INSERT INTO billing_invoices(
        id,tenant_id,provider,provider_invoice_id,status,currency,amount_due,amount_paid,
        provider_event_created_at,created_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?)""",
        ("invoice-a", "tenant-a", "stripe", "inv-a", "paid", "USD", 1000, 1000, 200, 200))
    db.execute("""INSERT INTO billing_invoices(
        id,tenant_id,provider,provider_invoice_id,status,currency,amount_due,amount_paid,
        provider_event_created_at,created_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(provider,provider_invoice_id) DO UPDATE SET
      status=excluded.status,amount_due=excluded.amount_due,amount_paid=excluded.amount_paid,
      provider_event_created_at=excluded.provider_event_created_at
    WHERE billing_invoices.tenant_id=excluded.tenant_id
      AND billing_invoices.provider_event_created_at<=excluded.provider_event_created_at""",
        ("invoice-new", "tenant-a", "stripe", "inv-a", "open", "USD", 1000, 0, 150, 250))
    row = db.execute("SELECT status,amount_paid,provider_event_created_at FROM billing_invoices WHERE id='invoice-a'").fetchone()
    assert row == ("paid", 1000, 200)


def test_newer_invoice_snapshot_advances_state_and_ordering_watermark():
    db = database()
    db.execute("INSERT INTO tenants(id,slug,display_name,created_at,updated_at) VALUES(?,?,?,?,?)",
               ("tenant-a", "tenant-a", "Tenant A", 1, 1))
    db.execute("""INSERT INTO billing_invoices(
        id,tenant_id,provider,provider_invoice_id,status,currency,amount_due,amount_paid,
        provider_event_created_at,created_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?)""",
        ("invoice-a", "tenant-a", "stripe", "inv-a", "open", "USD", 1000, 0, 100, 100))
    changed = db.execute("""UPDATE billing_invoices SET status=?,amount_paid=?,provider_event_created_at=?
        WHERE tenant_id=? AND provider=? AND provider_invoice_id=? AND provider_event_created_at<=?""",
        ("paid", 1000, 220, "tenant-a", "stripe", "inv-a", 220)).rowcount
    assert changed == 1
    assert db.execute("SELECT status,amount_paid,provider_event_created_at FROM billing_invoices WHERE id='invoice-a'").fetchone() == ("paid", 1000, 220)
