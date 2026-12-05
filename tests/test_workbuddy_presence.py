"""Durable WorkBuddy presence API tests."""
from __future__ import annotations

import sqlite3

import pytest

import a2a_hub.server as server

TOKEN = "test-workbuddy-connector-token-0123456789"
BASE = "/integrations/workbuddy/v1"


def configure(monkeypatch, tmp_path, ttl=90):
    monkeypatch.setattr(server.hub.settings, "workbuddy_connector_token", TOKEN)
    monkeypatch.setattr(server.hub.settings, "workbuddy_connector_id", "workbuddy-personal")
    monkeypatch.setattr(server.hub.settings, "workbuddy_connector_allowed_agents", "echo-a,workbuddy")
    monkeypatch.setattr(server.hub.settings, "workbuddy_connector_lease_seconds", 120)
    monkeypatch.setattr(server.hub.settings, "workbuddy_presence_db_path", str(tmp_path / "presence.db"))
    monkeypatch.setattr(server.hub.settings, "workbuddy_presence_ttl_seconds", ttl)


def auth():
    return {"X-WorkBuddy-Connector-Token": TOKEN}


def handshake(client):
    return client.post(
        f"{BASE}/handshake",
        headers=auth(),
        json={
            "connector_id": "workbuddy-personal",
            "protocol_version": "1.0",
            "client_version": "5.11.3.0",
            "capabilities": ["claim", "heartbeat"],
        },
    )


def test_presence_is_offline_until_handshake(client, monkeypatch, tmp_path):
    configure(monkeypatch, tmp_path)
    response = client.get(f"{BASE}/presence", headers=auth())
    assert response.status_code == 200
    assert response.json()["online"] is False
    assert response.json()["status"] == "offline"
    assert response.json()["reason"] == "handshake_not_seen"


def test_heartbeat_requires_a_registered_handshake(client, monkeypatch, tmp_path):
    configure(monkeypatch, tmp_path)
    response = client.post(
        f"{BASE}/heartbeat",
        headers=auth(),
        json={
            "connector_id": "workbuddy-personal",
            "heartbeat_id": "heartbeat-0001",
            "status": "idle",
        },
    )
    assert response.status_code == 409


def test_handshake_persists_presence_and_negotiated_capabilities(client, monkeypatch, tmp_path):
    configure(monkeypatch, tmp_path)
    response = handshake(client)
    assert response.status_code == 200
    assert response.json()["presence_ttl_seconds"] == 90

    # A new store instance is created for every request; state must survive it.
    presence = client.get(f"{BASE}/presence", headers=auth())
    assert presence.status_code == 200
    body = presence.json()
    assert body["online"] is True
    assert body["status"] == "idle"
    assert body["connector_id"] == "workbuddy-personal"
    assert body["client_version"] == "5.11.3.0"
    assert body["capabilities"] == ["claim", "heartbeat"]
    assert body["last_heartbeat_id"] is None


def test_heartbeat_updates_durable_status_and_task(client, monkeypatch, tmp_path):
    configure(monkeypatch, tmp_path)
    assert handshake(client).status_code == 200
    receipt = client.post(
        f"{BASE}/heartbeat",
        headers=auth(),
        json={
            "connector_id": "workbuddy-personal",
            "heartbeat_id": "heartbeat-0002",
            "status": "busy",
            "current_task_id": "task-123",
        },
    )
    assert receipt.status_code == 200
    assert receipt.json()["receipt_id"] == "heartbeat-0002"

    presence = client.get(f"{BASE}/presence", headers=auth()).json()
    assert presence["online"] is True
    assert presence["status"] == "busy"
    assert presence["current_task_id"] == "task-123"
    assert presence["last_heartbeat_id"] == "heartbeat-0002"


def test_presence_expires_to_offline_after_ttl(client, monkeypatch, tmp_path):
    configure(monkeypatch, tmp_path, ttl=90)
    clock = {"now": 1000.0}
    monkeypatch.setattr("a2a_hub.workbuddy_presence.time.time", lambda: clock["now"])
    assert handshake(client).status_code == 200
    receipt = client.post(
        f"{BASE}/heartbeat",
        headers=auth(),
        json={
            "connector_id": "workbuddy-personal",
            "heartbeat_id": "heartbeat-0003",
            "status": "busy",
            "current_task_id": "task-456",
        },
    )
    assert receipt.status_code == 200

    clock["now"] = 1091.0
    body = client.get(f"{BASE}/presence", headers=auth()).json()
    assert body["online"] is False
    assert body["status"] == "offline"
    assert body["last_status"] == "busy"
    assert body["current_task_id"] is None
    assert body["seconds_since_seen"] == 91.0


def test_presence_endpoint_requires_connector_auth(client, monkeypatch, tmp_path):
    configure(monkeypatch, tmp_path)
    missing = client.get(f"{BASE}/presence")
    wrong = client.get(f"{BASE}/presence", headers={"X-WorkBuddy-Connector-Token": "x" * 40})
    assert missing.status_code == 401
    assert wrong.status_code == 403


def test_presence_store_closes_sqlite_connections(monkeypatch, tmp_path):
    import sqlite3

    from a2a_hub.workbuddy_presence import WorkBuddyPresenceStore

    class TrackingConnection(sqlite3.Connection):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self.was_closed = False

        def close(self):
            self.was_closed = True
            super().close()

    store = WorkBuddyPresenceStore(tmp_path / "tracked.db")
    connections = []

    def tracked_connect():
        db = sqlite3.connect(
            store.db_path, timeout=10, factory=TrackingConnection
        )
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA busy_timeout = 10000")
        connections.append(db)
        return db

    monkeypatch.setattr(store, "_connect", tracked_connect)
    store.record_handshake("workbuddy-personal", "1.0", "test", ["heartbeat"])
    assert connections[-1].was_closed is True

    assert store.record_heartbeat(
        "workbuddy-personal", "heartbeat-0001", "busy", "task-1"
    )
    assert connections[-1].was_closed is True

    assert store.get_presence("workbuddy-personal")["current_task_id"] == "task-1"
    assert connections[-1].was_closed is True


def test_t273_concurrent_initialization_of_empty_presence_database(tmp_path):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from a2a_hub.workbuddy_presence import WorkBuddyPresenceStore

    path = tmp_path / "concurrent-empty.db"
    barrier = Barrier(8)

    def initialize(_index):
        barrier.wait(timeout=5)
        return WorkBuddyPresenceStore(path)

    with ThreadPoolExecutor(max_workers=8) as pool:
        stores = list(pool.map(initialize, range(8)))

    assert len(stores) == 8
    with sqlite3.connect(path) as db:
        event_columns = {row[1] for row in db.execute("PRAGMA table_info(workbuddy_connection_events)")}
        presence_columns = {row[1] for row in db.execute("PRAGMA table_info(workbuddy_presence)")}
    assert {
        "recovery_revision", "decision_snapshot_id", "decision_disposition", "decision_at"
    } <= event_columns
    assert "last_heartbeat_seq" in presence_columns


def test_t274_concurrent_upgrade_of_legacy_presence_database_preserves_rows(tmp_path):
    import sqlite3
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from a2a_hub.workbuddy_presence import WorkBuddyPresenceStore

    path = tmp_path / "concurrent-legacy.db"
    with sqlite3.connect(path) as db:
        db.execute("""
            CREATE TABLE workbuddy_connection_events (
                connector_id TEXT PRIMARY KEY,
                last_error_code TEXT,
                last_error_at REAL,
                reconnect_attempt INTEGER NOT NULL DEFAULT 0
            )
        """)
        db.execute(
            "INSERT INTO workbuddy_connection_events VALUES (?, ?, ?, ?)",
            ("workbuddy-personal", "timeout", 123.5, 3),
        )
        db.execute("""
            CREATE TABLE workbuddy_presence (
                connector_id TEXT PRIMARY KEY,
                protocol_version TEXT NOT NULL,
                client_version TEXT NOT NULL,
                capabilities_json TEXT NOT NULL,
                status TEXT NOT NULL,
                current_task_id TEXT,
                last_heartbeat_id TEXT,
                first_seen_at REAL NOT NULL,
                last_seen_at REAL NOT NULL
            )
        """)
        db.execute(
            "INSERT INTO workbuddy_presence VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            ("workbuddy-personal", "1.0", "legacy", '["heartbeat"]',
             "busy", "task-legacy", "hb-legacy", 100.0, 200.0),
        )

    barrier = Barrier(8)

    def initialize(_index):
        barrier.wait(timeout=5)
        return WorkBuddyPresenceStore(path)

    with ThreadPoolExecutor(max_workers=8) as pool:
        stores = list(pool.map(initialize, range(8)))

    assert len(stores) == 8
    events = stores[0].get_runtime_events("workbuddy-personal")
    presence = stores[0].get_presence("workbuddy-personal", now=200.0)
    assert events["last_error_code"] == "timeout"
    assert events["last_error_at"] == 123.5
    assert events["reconnect_attempt"] == 3
    assert events["recovery_revision"] == 0
    assert presence["current_task_id"] == "task-legacy"
    assert presence["last_heartbeat_id"] == "hb-legacy"
    assert presence["last_heartbeat_seq"] is None


def test_t275_repeated_startup_migrations_are_idempotent_and_preserve_state(tmp_path):
    from a2a_hub.workbuddy_presence import WorkBuddyPresenceStore

    path = tmp_path / "repeated-startup.db"
    first = WorkBuddyPresenceStore(path)
    first.record_handshake("workbuddy-personal", "1.0", "test-client", ["heartbeat"])
    first.record_error("workbuddy-personal", "timeout")
    before = first.get_runtime_events("workbuddy-personal")

    for _ in range(12):
        WorkBuddyPresenceStore(path)

    after = WorkBuddyPresenceStore(path).get_runtime_events("workbuddy-personal")
    assert after == before
    with sqlite3.connect(path) as db:
        event_columns = [row[1] for row in db.execute("PRAGMA table_info(workbuddy_connection_events)")]
    assert event_columns.count("recovery_revision") == 1
    assert event_columns.count("decision_snapshot_id") == 1


def test_t276_migration_suppresses_only_verified_duplicate_column_race(tmp_path):
    import sqlite3

    from a2a_hub.workbuddy_presence import WorkBuddyPresenceStore

    path = tmp_path / "migration-race.db"
    with sqlite3.connect(path) as raw:
        raw.execute("""
            CREATE TABLE workbuddy_connection_events (
                connector_id TEXT PRIMARY KEY,
                recovery_revision INTEGER NOT NULL DEFAULT 0
            )
        """)

    class StaleSchemaView:
        def __init__(self, connection, failure):
            self.connection = connection
            self.failure = failure
            self.schema_reads = 0

        def execute(self, sql):
            if sql.startswith("PRAGMA table_info"):
                self.schema_reads += 1
                if self.schema_reads == 1:
                    return []
                return self.connection.execute(sql)
            if sql.startswith("ALTER TABLE"):
                raise sqlite3.OperationalError(self.failure)
            return self.connection.execute(sql)

    with sqlite3.connect(path) as raw:
        raw.row_factory = sqlite3.Row
        duplicate_race = StaleSchemaView(raw, "duplicate column name: recovery_revision")
        WorkBuddyPresenceStore._ensure_column(
            duplicate_race, "workbuddy_connection_events", "recovery_revision",
            "INTEGER NOT NULL DEFAULT 0",
        )
        unrelated_failure = StaleSchemaView(raw, "disk I/O error")
        with pytest.raises(sqlite3.OperationalError, match="disk I/O error"):
            WorkBuddyPresenceStore._ensure_column(
                unrelated_failure, "workbuddy_connection_events", "recovery_revision",
                "INTEGER NOT NULL DEFAULT 0",
            )


def test_schema_initialization_retries_transient_sqlite_lock_errors(monkeypatch, tmp_path):
    from a2a_hub.workbuddy_presence import WorkBuddyPresenceStore

    original = WorkBuddyPresenceStore._initialize_schema_once
    attempts = {"count": 0}

    def flaky_initialize(self):
        attempts["count"] += 1
        if attempts["count"] < 4:
            raise sqlite3.OperationalError("database is locked")
        return original(self)

    monkeypatch.setattr(WorkBuddyPresenceStore, "_initialize_schema_once", flaky_initialize)
    store = WorkBuddyPresenceStore(tmp_path / "retry-lock.db")
    assert attempts["count"] == 4
    assert store.get_presence("not-registered") is None


def test_schema_initialization_does_not_retry_non_transient_sqlite_errors(monkeypatch, tmp_path):
    from a2a_hub.workbuddy_presence import WorkBuddyPresenceStore

    attempts = {"count": 0}

    def fail_permission(self):
        attempts["count"] += 1
        raise sqlite3.OperationalError("permission denied")

    monkeypatch.setattr(WorkBuddyPresenceStore, "_initialize_schema_once", fail_permission)
    with pytest.raises(sqlite3.OperationalError, match="permission denied"):
        WorkBuddyPresenceStore(tmp_path / "no-retry.db")
    assert attempts["count"] == 1


def test_schema_initialization_stops_after_bounded_transient_retries(monkeypatch, tmp_path):
    from a2a_hub.workbuddy_presence import MAX_SCHEMA_INIT_ATTEMPTS, WorkBuddyPresenceStore

    attempts = {"count": 0}

    def always_locked(self):
        attempts["count"] += 1
        raise sqlite3.OperationalError("attempt to write a readonly database")

    monkeypatch.setattr(WorkBuddyPresenceStore, "_initialize_schema_once", always_locked)
    with pytest.raises(sqlite3.OperationalError, match="readonly database"):
        WorkBuddyPresenceStore(tmp_path / "bounded-retry.db")
    assert attempts["count"] == MAX_SCHEMA_INIT_ATTEMPTS
