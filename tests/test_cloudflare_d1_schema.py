"""Executable contract tests for the Cloudflare D1 commercial schema."""

from pathlib import Path
import sqlite3


MIGRATION = (
    Path(__file__).resolve().parents[1]
    / "cloudflare"
    / "migrations"
    / "0001_commercial_core.sql"
)


def database():
    connection = sqlite3.connect(":memory:")
    connection.execute("PRAGMA foreign_keys = ON")
    connection.executescript(MIGRATION.read_text(encoding="utf-8"))
    return connection


def test_migration_creates_tenant_scoped_commercial_entities():
    connection = database()
    connection.execute(
        "INSERT INTO tenants(id, slug, display_name, created_at, updated_at) VALUES(?,?,?,?,?)",
        ("tenant-1", "acme", "Acme", 1, 1),
    )
    connection.execute(
        """INSERT INTO agents(id, tenant_id, external_id, display_name, status, created_at, updated_at)
           VALUES(?,?,?,?,?,?,?)""",
        ("agent-1", "tenant-1", "worker-a", "Worker A", "active", 1, 1),
    )
    connection.execute(
        """INSERT INTO messages(id, tenant_id, conversation_id, sender_agent_id, recipient_agent_id,
                                idempotency_key, payload_json, created_at, updated_at)
           VALUES(?,?,?,?,?,?,?,?,?)""",
        ("msg-1", "tenant-1", "conv-1", "agent-1", "agent-1", "idem-1", "{}", 1, 1),
    )
    connection.execute(
        """INSERT INTO delivery_attempts(id, tenant_id, message_id, attempt_no, status, created_at)
           VALUES(?,?,?,?,?,?)""",
        ("attempt-1", "tenant-1", "msg-1", 1, "started", 1),
    )
    connection.execute(
        """INSERT INTO usage_events(id, tenant_id, agent_id, event_type, units, request_id, occurred_at)
           VALUES(?,?,?,?,?,?,?)""",
        ("usage-1", "tenant-1", "agent-1", "message.accepted", 1, "req-1", 1),
    )
    assert connection.execute("SELECT count(*) FROM messages").fetchone()[0] == 1


def test_api_key_schema_stores_digest_and_enforces_digest_length():
    connection = database()
    connection.execute(
        "INSERT INTO tenants(id, slug, display_name, created_at, updated_at) VALUES(?,?,?,?,?)",
        ("tenant-1", "acme", "Acme", 1, 1),
    )
    connection.execute(
        """INSERT INTO api_keys(id, tenant_id, label, key_prefix, key_hash, created_at)
           VALUES(?,?,?,?,?,?)""",
        ("key-1", "tenant-1", "CI", "a2a_live_", "a" * 64, 1),
    )
    try:
        connection.execute(
            """INSERT INTO api_keys(id, tenant_id, label, key_prefix, key_hash, created_at)
               VALUES(?,?,?,?,?,?)""",
            ("key-2", "tenant-1", "bad", "a2a_live_", "short", 1),
        )
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("short API-key digest must be rejected")


def test_message_idempotency_is_tenant_scoped_and_unique():
    connection = database()
    connection.execute(
        "INSERT INTO tenants(id, slug, display_name, created_at, updated_at) VALUES(?,?,?,?,?)",
        ("tenant-1", "acme", "Acme", 1, 1),
    )
    connection.execute(
        "INSERT INTO agents(id, tenant_id, external_id, display_name, created_at, updated_at) VALUES(?,?,?,?,?,?)",
        ("agent-1", "tenant-1", "worker-a", "Worker A", 1, 1),
    )
    row = ("msg-1", "tenant-1", "conv-1", "agent-1", None, "same-key", "{}", 1, 1)
    connection.execute(
        """INSERT INTO messages(id, tenant_id, conversation_id, sender_agent_id, recipient_agent_id,
                                idempotency_key, payload_json, created_at, updated_at)
           VALUES(?,?,?,?,?,?,?,?,?)""",
        row,
    )
    try:
        connection.execute(
            """INSERT INTO messages(id, tenant_id, conversation_id, sender_agent_id, recipient_agent_id,
                                    idempotency_key, payload_json, created_at, updated_at)
               VALUES(?,?,?,?,?,?,?,?,?)""",
            ("msg-2", "tenant-1", "conv-1", "agent-1", None, "same-key", "{}", 1, 1),
        )
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("duplicate idempotency key must be rejected")
