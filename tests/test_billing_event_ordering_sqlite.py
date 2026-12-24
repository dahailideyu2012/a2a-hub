import sqlite3
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "cloudflare" / "migrations"

INSERT_EVENT = """INSERT INTO billing_event_ordering(
  id,provider,provider_event_id,tenant_id,subscription_id,event_type,
  provider_created_at,received_at,payload_digest
) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(provider,provider_event_id) DO NOTHING"""

UPDATE_SUBSCRIPTION = """UPDATE subscriptions SET status=?,
  current_period_start=COALESCE(?,current_period_start),
  current_period_end=COALESCE(?,current_period_end),
  cancel_at_period_end=COALESCE(?,cancel_at_period_end),
  canceled_at=COALESCE(?,canceled_at),updated_at=?
  WHERE tenant_id=? AND id=? AND provider=?
  AND EXISTS(SELECT 1 FROM billing_event_ordering e
    WHERE e.provider=? AND e.provider_event_id=? AND e.tenant_id=?
      AND e.subscription_id=? AND e.id=?)
  AND NOT EXISTS(SELECT 1 FROM billing_event_ordering newer
    WHERE newer.tenant_id=? AND newer.subscription_id=? AND newer.provider=?
      AND (newer.provider_created_at>? OR
        (newer.provider_created_at=? AND
          (newer.provider>? OR (newer.provider=? AND newer.provider_event_id>?)))))"""


def database():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    for name in ("0001_commercial_core.sql", "0009_subscription_billing.sql", "0014_billing_event_ordering.sql"):
        db.executescript((MIGRATIONS / name).read_text(encoding="utf-8"))
    return db


def seed(db, tenant_id="tenant-1", subscription_id="sub-1", provider="stripe"):
    db.execute(
        "INSERT INTO tenants(id,slug,display_name,status,plan_code,created_at,updated_at) VALUES(?,?,?,'active','pro',1,1)",
        (tenant_id, tenant_id, tenant_id),
    )
    db.execute(
        """INSERT INTO subscriptions(
          id,tenant_id,plan_code,status,provider,provider_subscription_id,
          current_period_start,current_period_end,cancel_at_period_end,canceled_at,created_at,updated_at
        ) VALUES(?,?,?,'incomplete',?,?,0,0,0,NULL,1,1)""",
        (subscription_id, tenant_id, "pro", provider, "provider-" + subscription_id),
    )


def apply(db, *, tenant="tenant-1", subscription="sub-1", provider="stripe", event_id="evt-1", provider_time=100, received=120, status="active", digest="a" * 64):
    event_row_id = str(uuid.uuid4())
    with db:
        inserted = db.execute(INSERT_EVENT, (
            event_row_id, provider, event_id, tenant, subscription, "subscription.updated",
            provider_time, received, digest,
        )).rowcount
        updated = db.execute(UPDATE_SUBSCRIPTION, (
            status, None, None, None, None, received, tenant, subscription, provider,
            provider, event_id, tenant, subscription, event_row_id, tenant, subscription,
            provider, provider_time, provider_time, provider, provider, event_id,
        )).rowcount
    return inserted, updated


def test_migration_enforces_provider_event_uniqueness_and_composite_tenant_subscription_fk():
    db = database()
    seed(db)
    apply(db)
    assert db.execute("SELECT COUNT(*) FROM billing_event_ordering").fetchone()[0] == 1
    try:
        db.execute(
            "INSERT INTO billing_event_ordering(id,provider,provider_event_id,tenant_id,subscription_id,event_type,provider_created_at,received_at,payload_digest) VALUES('bad','stripe','evt-foreign','tenant-1','missing','subscription.updated',101,121,'')"
        )
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("composite tenant/subscription foreign key must reject missing subscription")
    try:
        db.execute(
            "INSERT INTO billing_event_ordering(id,provider,provider_event_id,tenant_id,subscription_id,event_type,provider_created_at,received_at,payload_digest) VALUES('duplicate','stripe','evt-1','tenant-1','sub-1','subscription.updated',101,121,'')"
        )
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("provider/event ID uniqueness must reject duplicate event key")


def test_newer_provider_event_wins_when_older_event_arrives_later():
    db = database()
    seed(db)
    assert apply(db, event_id="evt-new", provider_time=200, received=210, status="active") == (1, 1)
    assert apply(db, event_id="evt-old", provider_time=100, received=220, status="past_due") == (1, 0)
    assert db.execute("SELECT status,updated_at FROM subscriptions WHERE id='sub-1'").fetchone() == ("active", 210)
    assert db.execute("SELECT COUNT(*) FROM billing_event_ordering").fetchone()[0] == 2


def test_equal_provider_timestamp_uses_provider_then_event_id_deterministic_tie_break():
    db = database()
    seed(db)
    assert apply(db, event_id="evt-z", provider_time=100, received=110, status="active") == (1, 1)
    assert apply(db, event_id="evt-a", provider_time=100, received=120, status="past_due") == (1, 0)
    assert apply(db, event_id="evt-zz", provider_time=100, received=130, status="canceled") == (1, 1)
    assert db.execute("SELECT status,updated_at FROM subscriptions WHERE id='sub-1'").fetchone() == ("canceled", 130)


def test_event_from_another_provider_cannot_update_this_subscription():
    db = database()
    seed(db, provider="stripe")
    assert apply(db, provider="paypal", event_id="evt-paypal", provider_time=500, received=510, status="canceled") == (1, 0)
    assert db.execute("SELECT provider,status FROM subscriptions WHERE id='sub-1'").fetchone() == ("stripe", "incomplete")
    assert db.execute("SELECT COUNT(*) FROM billing_event_ordering WHERE provider='paypal'").fetchone()[0] == 1
    assert apply(db, provider="stripe", event_id="evt-stripe", provider_time=200, received=520, status="active") == (1, 1)
    assert db.execute("SELECT status FROM subscriptions WHERE id='sub-1'").fetchone()[0] == "active"


def test_duplicate_event_key_does_not_change_original_digest_or_subscription():
    db = database()
    seed(db)
    assert apply(db, event_id="evt-1", provider_time=100, received=110, status="active", digest="a" * 64) == (1, 1)
    assert apply(db, event_id="evt-1", provider_time=200, received=120, status="canceled", digest="b" * 64) == (0, 0)
    row = db.execute("SELECT payload_digest,provider_created_at FROM billing_event_ordering WHERE provider='stripe' AND provider_event_id='evt-1'").fetchone()
    assert row == ("a" * 64, 100)
    assert db.execute("SELECT status FROM subscriptions WHERE id='sub-1'").fetchone()[0] == "active"


def test_reconciliation_query_is_tenant_scoped_and_orders_by_receipt_time():
    db = database()
    seed(db, "tenant-1", "sub-1")
    seed(db, "tenant-2", "sub-2")
    apply(db, tenant="tenant-1", subscription="sub-1", event_id="evt-1", provider_time=100, received=120)
    apply(db, tenant="tenant-2", subscription="sub-2", event_id="evt-2", provider_time=100, received=130)
    rows = db.execute(
        """SELECT e.provider_event_id,e.received_at,CASE WHEN EXISTS(
             SELECT 1 FROM billing_event_ordering newer WHERE newer.tenant_id=e.tenant_id
             AND newer.subscription_id=e.subscription_id AND newer.provider=e.provider
             AND newer.provider_created_at>e.provider_created_at) THEN 1 ELSE 0 END AS likely_superseded
           FROM billing_event_ordering e WHERE e.tenant_id=? ORDER BY e.received_at DESC,e.id DESC LIMIT ?""",
        ("tenant-1", 10),
    ).fetchall()
    assert rows == [("evt-1", 120, 0)]
