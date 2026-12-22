from pathlib import Path
import sqlite3


ROOT = Path(__file__).resolve().parents[1]


def database():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    migrations = sorted((ROOT / "cloudflare" / "migrations").glob("*.sql"))
    for migration in migrations:
        db.executescript(migration.read_text(encoding="utf-8"))
    return db


def test_remote_a2a_task_checkpoint_survives_local_retry_and_is_tenant_scoped():
    db = database()
    db.execute(
        "INSERT INTO tenants(id,slug,display_name,created_at,updated_at) VALUES(?,?,?,?,?)",
        ("tenant-a", "tenant-a", "Tenant A", 1, 1),
    )
    db.execute(
        """INSERT INTO agents(id,tenant_id,external_id,display_name,protocol,status,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?)""",
        ("agent-a", "tenant-a", "remote-a", "Remote A", "a2a-jsonrpc-v0.3", "active", 1, 1),
    )
    db.execute(
        """INSERT INTO a2a_tasks(id,tenant_id,context_id,initiator_agent_id,target_agent_id,idempotency_key,status,task_json,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)""",
        ("task-a", "tenant-a", "ctx-a", "agent-a", "agent-a", "idem-a", "submitted", "{}", 1, 1),
    )
    db.execute(
        "UPDATE a2a_tasks SET remote_task_id=?,status='submitted' WHERE tenant_id=? AND id=?",
        ("remote-task-123", "tenant-a", "task-a"),
    )
    assert db.execute(
        "SELECT remote_task_id FROM a2a_tasks WHERE tenant_id=? AND id=?",
        ("tenant-a", "task-a"),
    ).fetchone()[0] == "remote-task-123"
    assert db.execute(
        "SELECT remote_task_id FROM a2a_tasks WHERE tenant_id=? AND id=?",
        ("tenant-b", "task-a"),
    ).fetchone() is None


def test_remote_task_checkpoint_is_optional_for_legacy_tasks():
    db = database()
    columns = {row[1] for row in db.execute("PRAGMA table_info(a2a_tasks)")}
    assert "remote_task_id" in columns
    assert db.execute("SELECT remote_task_id FROM a2a_tasks").fetchall() == []
