"""Real SQLite checks for tenant-scoped, monotonic remote capability sync."""
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def database():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    for path in sorted((ROOT / "cloudflare" / "migrations").glob("*.sql")):
        db.executescript(path.read_text(encoding="utf-8"))
    db.execute("INSERT INTO tenants(id,slug,display_name,created_at,updated_at) VALUES('t1','t1','Tenant',1,1)")
    db.execute("INSERT INTO agents(id,tenant_id,external_id,display_name,status,created_at,updated_at) VALUES('a1','t1','remote-1','Remote','active',1,1)")
    return db


def test_capability_sync_migration_and_tenant_fence():
    db = database()
    try:
        columns = {row[1] for row in db.execute("PRAGMA table_info(agents)")}
        assert {"remote_capability_revision", "remote_capabilities_json", "remote_capability_synced_at", "remote_capability_etag"} <= columns
        sql = ("UPDATE agents SET remote_capability_revision=?,remote_capabilities_json=?,remote_capability_synced_at=?,remote_capability_etag=? "
               "WHERE tenant_id=? AND id=? AND status='active' AND remote_capability_revision<?")
        assert db.execute(sql, (2, '[{"id":"chat","version":"1"}]', 10, None, "t1", "a1", 2)).rowcount == 1
        assert db.execute(sql, (1, "[]", 11, None, "t1", "a1", 1)).rowcount == 0
        assert db.execute(sql, (3, "[]", 12, None, "other", "a1", 3)).rowcount == 0
        db.execute("INSERT INTO agent_capability_sync_events(tenant_id,agent_id,revision,snapshot_json,removed_ids_json,synced_at) VALUES(?,?,?,?,?,?)",
                   ("t1", "a1", 2, '[{"id":"chat","version":"1"}]', "[]", 10))
        assert db.execute("SELECT count(*) FROM agent_capability_sync_events WHERE tenant_id='t1'").fetchone()[0] == 1
        assert db.execute("PRAGMA foreign_key_check").fetchall() == []
    finally:
        db.close()
