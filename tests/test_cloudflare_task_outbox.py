"""SQLite contract tests for the durable A2A task outbox migration."""
from pathlib import Path
import sqlite3

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = sorted((ROOT / "cloudflare" / "migrations").glob("*.sql"))


def database():
    connection = sqlite3.connect(":memory:")
    connection.execute("PRAGMA foreign_keys = ON")
    for migration in MIGRATIONS:
        connection.executescript(migration.read_text(encoding="utf-8"))
    return connection


def seed_task(connection, tenant_id="tenant-1", task_id="task-1"):
    connection.execute(
        "INSERT INTO tenants(id,slug,display_name,created_at,updated_at) VALUES(?,?,?,?,?)",
        (tenant_id, tenant_id, tenant_id, 1, 1),
    )
    connection.execute(
        """INSERT INTO agents(id,tenant_id,external_id,display_name,status,created_at,updated_at)
           VALUES(?,?,?,?,?,?,?)""",
        ("agent-" + tenant_id, tenant_id, "external-" + tenant_id, "Agent", "active", 1, 1),
    )
    connection.execute(
        """INSERT INTO a2a_tasks(id,tenant_id,context_id,initiator_agent_id,target_agent_id,
                                idempotency_key,status,task_json,created_at,updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?)""",
        (task_id, tenant_id, "ctx", "agent-" + tenant_id, None, "idem-" + task_id,
         "submitted", '{"input":"x"}', 1, 1),
    )


def test_task_outbox_accepts_only_tenant_owned_task_and_is_unique():
    connection = database()
    seed_task(connection)
    connection.execute(
        """INSERT INTO task_outbox(id,tenant_id,task_id,payload_json,status,attempts,
                                   next_attempt_at,created_at,updated_at)
           VALUES(?,?,?,?,?,?,?,?,?)""",
        ("outbox-1", "tenant-1", "task-1", '{"input":"x"}', "pending", 0, 1, 1, 1),
    )
    assert connection.execute("SELECT count(*) FROM task_outbox WHERE tenant_id='tenant-1'").fetchone()[0] == 1
    try:
        connection.execute(
            """INSERT INTO task_outbox(id,tenant_id,task_id,payload_json,status,attempts,
                                       next_attempt_at,created_at,updated_at)
               VALUES(?,?,?,?,?,?,?,?,?)""",
            ("outbox-2", "tenant-1", "task-1", "{}", "pending", 0, 1, 1, 1),
        )
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("a task must have at most one outbox row")


def test_task_outbox_rejects_cross_tenant_or_missing_task_reference():
    connection = database()
    seed_task(connection)
    try:
        connection.execute(
            """INSERT INTO task_outbox(id,tenant_id,task_id,payload_json,status,attempts,
                                       next_attempt_at,created_at,updated_at)
               VALUES(?,?,?,?,?,?,?,?,?)""",
            ("outbox-bad", "tenant-2", "task-1", "{}", "pending", 0, 1, 1, 1),
        )
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("task outbox must reference a task in the same tenant")


def test_task_outbox_has_due_dispatch_index_and_status_guard():
    connection = database()
    indexes = {row[1] for row in connection.execute("PRAGMA index_list(task_outbox)")}
    assert "idx_task_outbox_due" in indexes
    seed_task(connection)
    try:
        connection.execute(
            """INSERT INTO task_outbox(id,tenant_id,task_id,payload_json,status,attempts,
                                       next_attempt_at,created_at,updated_at)
               VALUES(?,?,?,?,?,?,?,?,?)""",
            ("outbox-bad", "tenant-1", "task-1", "{}", "unknown", 0, 1, 1, 1),
        )
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("unknown outbox statuses must be rejected")
