"""SQLite contract tests for tenant API rate-limit storage."""
from pathlib import Path
import sqlite3

ROOT = Path(__file__).resolve().parents[1]


def database():
    connection = sqlite3.connect(":memory:")
    connection.execute("PRAGMA foreign_keys = ON")
    for migration in sorted((ROOT / "cloudflare" / "migrations").glob("*.sql")):
        connection.executescript(migration.read_text(encoding="utf-8"))
    connection.execute(
        "INSERT INTO tenants(id,slug,display_name,created_at,updated_at) VALUES(?,?,?,?,?)",
        ("tenant-1", "tenant-1", "Tenant", 1, 1),
    )
    return connection


def test_rate_limit_bucket_is_tenant_scoped_and_window_unique():
    connection = database()
    connection.execute(
        "INSERT INTO api_rate_limits(tenant_id,bucket,window_start,count,updated_at) VALUES(?,?,?,?,?)",
        ("tenant-1", "api:v1", 60, 1, 61),
    )
    try:
        connection.execute(
            "INSERT INTO api_rate_limits(tenant_id,bucket,window_start,count,updated_at) VALUES(?,?,?,?,?)",
            ("tenant-1", "api:v1", 60, 2, 62),
        )
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("duplicate tenant/bucket/window must be rejected")


def test_rate_limit_count_cannot_be_negative_and_tenant_delete_cascades():
    connection = database()
    try:
        connection.execute(
            "INSERT INTO api_rate_limits(tenant_id,bucket,window_start,count,updated_at) VALUES(?,?,?,?,?)",
            ("tenant-1", "api:v1", 60, -1, 61),
        )
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("negative request count must be rejected")
    connection.execute(
        "INSERT INTO api_rate_limits(tenant_id,bucket,window_start,count,updated_at) VALUES(?,?,?,?,?)",
        ("tenant-1", "api:v1", 60, 1, 61),
    )
    connection.execute("DELETE FROM tenants WHERE id='tenant-1'")
    assert connection.execute("SELECT count(*) FROM api_rate_limits").fetchone()[0] == 0
