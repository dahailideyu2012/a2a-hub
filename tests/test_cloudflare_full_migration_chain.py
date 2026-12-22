from pathlib import Path
import sqlite3


ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "cloudflare" / "migrations"


def migrated_database():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    files = sorted(MIGRATIONS.glob("*.sql"))
    assert files, "Cloudflare migration directory must not be empty"
    for migration in files:
        db.executescript(migration.read_text(encoding="utf-8"))
    return db, files


def test_every_cloudflare_migration_applies_in_lexical_order_to_clean_sqlite():
    db, files = migrated_database()
    names = [item.name for item in files]
    assert names == sorted(names)
    assert names[0] == "0001_commercial_core.sql"
    assert names[-1] == "0012_scheduler_observability.sql"
    assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
    assert db.execute("PRAGMA foreign_key_check").fetchall() == []


def test_migration_chain_exposes_required_commercial_a2a_and_scheduler_tables():
    db, _ = migrated_database()
    tables = {
        row[0] for row in db.execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
        )
    }
    assert {
        "tenants", "api_keys", "agents", "messages", "usage_events",
        "subscriptions", "billing_invoices", "billing_provider_events",
        "a2a_tasks", "task_outbox", "automation_tasks",
        "automation_task_attempts", "scheduler_alerts", "scheduler_alert_events",
    } <= tables


def test_scheduler_migration_contract_has_five_lanes_and_lease_fencing():
    db, _ = migrated_database()
    columns = {row[1] for row in db.execute("PRAGMA table_info(automation_tasks)")}
    assert {
        "lane", "status", "attempt_count", "max_attempts", "lease_owner",
        "lease_token", "lease_expires_at", "available_at",
    } <= columns
    sql = db.execute(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='automation_tasks'"
    ).fetchone()[0]
    for lane in (
        "agent_interconnect", "security_permissions", "billing_operations",
        "platform_operations", "quality_infrastructure",
    ):
        assert lane in sql
    assert db.execute("SELECT json_valid('{}')").fetchone() == (1,)
