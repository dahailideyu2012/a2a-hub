from pathlib import Path
import sqlite3

ROOT = Path(__file__).resolve().parents[1]


def migrated_database():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    for migration in sorted((ROOT / "cloudflare" / "migrations").glob("*.sql")):
        db.executescript(migration.read_text(encoding="utf-8"))
    return db


def seed_tenant_and_agent(db, tenant_id):
    db.execute(
        "INSERT INTO tenants(id,slug,display_name,created_at,updated_at) VALUES(?,?,?,?,?)",
        (tenant_id, tenant_id, tenant_id, 1, 1),
    )
    db.execute(
        """INSERT INTO agents(id,tenant_id,external_id,display_name,protocol,status,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?)""",
        (f"{tenant_id}-agent", tenant_id, "agent", "Agent", "http-json", "active", 1, 1),
    )


def test_task_submission_outbox_dispatch_execution_and_idempotent_replay():
    db = migrated_database()
    seed_tenant_and_agent(db, "tenant-a")
    db.execute(
        """INSERT INTO a2a_tasks(id,tenant_id,context_id,initiator_agent_id,target_agent_id,
        idempotency_key,status,task_json,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)""",
        ("task-a", "tenant-a", "ctx-a", "tenant-a-agent", "tenant-a-agent",
         "idem-a", "submitted", '{"prompt":"hello"}', 10, 10),
    )
    db.execute(
        """INSERT INTO task_outbox(id,tenant_id,task_id,payload_json,status,next_attempt_at,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?)""",
        ("outbox-a", "tenant-a", "task-a", '{"tenantId":"tenant-a","taskId":"task-a"}',
         "pending", 10, 10, 10),
    )

    duplicate = db.execute(
        """INSERT INTO a2a_tasks(id,tenant_id,context_id,initiator_agent_id,target_agent_id,
        idempotency_key,status,task_json,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(tenant_id,idempotency_key) DO NOTHING""",
        ("task-duplicate", "tenant-a", "ctx-a", "tenant-a-agent", "tenant-a-agent",
         "idem-a", "submitted", '{"prompt":"different"}', 11, 11),
    ).rowcount
    assert duplicate == 0
    assert db.execute("SELECT id FROM a2a_tasks WHERE tenant_id=? AND idempotency_key=?",
                      ("tenant-a", "idem-a")).fetchone() == ("task-a",)

    dispatched = db.execute(
        "UPDATE task_outbox SET status='dispatched',dispatched_at=?,updated_at=? WHERE tenant_id=? AND task_id=? AND status='pending'",
        (12, 12, "tenant-a", "task-a"),
    ).rowcount
    assert dispatched == 1
    claimed = db.execute(
        """UPDATE a2a_tasks SET status='working',execution_attempts=execution_attempts+1,
        execution_lease_until=?,execution_lease_token=?,updated_at=?
        WHERE tenant_id=? AND id=? AND status='submitted'""",
        (100, "a" * 32, 13, "tenant-a", "task-a"),
    ).rowcount
    assert claimed == 1

    completed = db.execute(
        """UPDATE a2a_tasks SET status='completed',result_json=?,completed_at=?,updated_at=?,
        execution_lease_until=NULL,execution_lease_token=NULL
        WHERE tenant_id=? AND id=? AND status='working' AND execution_lease_token=?""",
        ('{"answer":42}', 20, 20, "tenant-a", "task-a", "a" * 32),
    ).rowcount
    assert completed == 1
    assert db.execute("SELECT status,result_json FROM a2a_tasks WHERE tenant_id=? AND id=?",
                      ("tenant-a", "task-a")).fetchone() == ("completed", '{"answer":42}')


def test_expired_worker_lease_is_recoverable_and_old_worker_cannot_commit():
    db = migrated_database()
    seed_tenant_and_agent(db, "tenant-a")
    db.execute(
        """INSERT INTO a2a_tasks(id,tenant_id,context_id,initiator_agent_id,target_agent_id,idempotency_key,
        status,task_json,execution_attempts,execution_lease_until,execution_lease_token,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        ("task-a", "tenant-a", "ctx-a", "tenant-a-agent", "tenant-a-agent", "idem-a",
         "working", "{}", 1, 100, "a" * 32, 10, 10),
    )
    recovered = db.execute(
        """UPDATE a2a_tasks SET status='submitted',execution_lease_until=NULL,
        execution_lease_token=NULL,updated_at=?
        WHERE tenant_id=? AND id=? AND status='working' AND execution_lease_until<=?""",
        (101, "tenant-a", "task-a", 101),
    ).rowcount
    assert recovered == 1
    assert db.execute(
        """UPDATE a2a_tasks SET status='completed',result_json='{}'
        WHERE tenant_id=? AND id=? AND status='working' AND execution_lease_token=?""",
        ("tenant-a", "task-a", "a" * 32),
    ).rowcount == 0
    assert db.execute("SELECT status,execution_lease_token FROM a2a_tasks WHERE id='task-a'").fetchone() == ("submitted", None)


def test_task_and_outbox_queries_are_tenant_scoped():
    db = migrated_database()
    seed_tenant_and_agent(db, "tenant-a")
    seed_tenant_and_agent(db, "tenant-b")
    db.execute(
        """INSERT INTO a2a_tasks(id,tenant_id,context_id,initiator_agent_id,target_agent_id,idempotency_key,
        status,task_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)""",
        ("task-a", "tenant-a", "ctx-a", "tenant-a-agent", "tenant-a-agent", "idem-a", "submitted", "{}", 1, 1),
    )
    assert db.execute("SELECT id FROM a2a_tasks WHERE tenant_id=? AND id=?", ("tenant-b", "task-a")).fetchone() is None
    assert db.execute("SELECT id FROM agents WHERE tenant_id=? AND id=?", ("tenant-b", "tenant-a-agent")).fetchone() is None
    assert db.execute("PRAGMA foreign_key_check").fetchall() == []
