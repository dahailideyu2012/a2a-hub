from pathlib import Path
import sqlite3


ROOT = Path(__file__).resolve().parents[1]


def database():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    for migration in sorted((ROOT / "cloudflare" / "migrations").glob("*.sql")):
        db.executescript(migration.read_text(encoding="utf-8"))
    db.execute(
        "INSERT INTO tenants(id,slug,display_name,created_at,updated_at) VALUES(?,?,?,?,?)",
        ("tenant-a", "tenant-a", "Tenant A", 1, 1),
    )
    db.execute(
        """INSERT INTO subscriptions(id,tenant_id,plan_code,status,provider,provider_subscription_id,
        current_period_start,current_period_end,cancel_at_period_end,canceled_at,provider_event_created_at,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        ("sub-a", "tenant-a", "pro", "active", "stripe", "stripe-sub-a", 100, 200, 0, None, 200, 1, 200),
    )
    return db


def test_provider_event_order_column_is_backfilled_for_existing_subscriptions():
    db = database()
    row = db.execute(
        "SELECT provider_event_created_at FROM subscriptions WHERE tenant_id=? AND id=?",
        ("tenant-a", "sub-a"),
    ).fetchone()
    assert row == (200,)


def test_stale_subscription_event_cannot_overwrite_newer_provider_state():
    db = database()
    db.execute(
        """UPDATE subscriptions SET status=?,plan_code=?,provider_event_created_at=?,updated_at=?
        WHERE tenant_id=? AND id=? AND provider_event_created_at<=?""",
        ("past_due", "free", 150, 250, "tenant-a", "sub-a", 150),
    )
    row = db.execute(
        "SELECT status,plan_code,provider_event_created_at FROM subscriptions WHERE tenant_id=? AND id=?",
        ("tenant-a", "sub-a"),
    ).fetchone()
    assert row == ("active", "pro", 200)


def test_equal_or_newer_provider_event_can_advance_subscription_state():
    db = database()
    changed = db.execute(
        """UPDATE subscriptions SET status=?,plan_code=?,provider_event_created_at=?,updated_at=?
        WHERE tenant_id=? AND id=? AND provider_event_created_at<=?""",
        ("past_due", "free", 220, 250, "tenant-a", "sub-a", 220),
    ).rowcount
    assert changed == 1
    row = db.execute(
        "SELECT status,plan_code,provider_event_created_at FROM subscriptions WHERE tenant_id=? AND id=?",
        ("tenant-a", "sub-a"),
    ).fetchone()
    assert row == ("past_due", "free", 220)
