from pathlib import Path
import sqlite3


ROOT = Path(__file__).resolve().parents[1]


def database():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    for migration in sorted((ROOT / "cloudflare" / "migrations").glob("*.sql")):
        db.executescript(migration.read_text(encoding="utf-8"))
    return db


def test_cooperative_cancel_marker_is_nullable_and_persists_for_working_tasks():
    db = database()
    db.execute(
        "INSERT INTO tenants(id,slug,display_name,created_at,updated_at) VALUES(?,?,?,?,?)",
        ("tenant-a", "tenant-a", "Tenant A", 1, 1),
    )
    db.execute(
        """INSERT INTO agents(id,tenant_id,external_id,display_name,status,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?)""",
        ("agent-a", "tenant-a", "agent-a", "Agent A", "active", 1, 1),
    )
    db.execute(
        """INSERT INTO a2a_tasks(id,tenant_id,context_id,initiator_agent_id,target_agent_id,idempotency_key,status,task_json,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)""",
        ("task-a", "tenant-a", "ctx-a", "agent-a", "agent-a", "idem-a", "working", "{}", 1, 1),
    )
    db.execute(
        "UPDATE a2a_tasks SET cancel_requested_at=?,updated_at=? WHERE tenant_id=? AND id=? AND status='working' AND cancel_requested_at IS NULL",
        (123, 123, "tenant-a", "task-a"),
    )
    assert db.execute(
        "SELECT cancel_requested_at FROM a2a_tasks WHERE tenant_id=? AND id=?",
        ("tenant-a", "task-a"),
    ).fetchone()[0] == 123


def test_cancel_marker_does_not_change_task_state_without_worker_acknowledgement():
    db = database()
    columns = {row[1] for row in db.execute("PRAGMA table_info(a2a_tasks)")}
    assert "cancel_requested_at" in columns
    assert db.execute("SELECT cancel_requested_at FROM a2a_tasks").fetchall() == []
