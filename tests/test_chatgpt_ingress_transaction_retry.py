from __future__ import annotations

import asyncio
import sqlite3

import pytest

from a2a_hub.chatgpt_ingress import IngressLedger


class _ExecuteFailOnce:
    """Connection proxy that injects one failure at the first write boundary."""

    def __init__(self, connection, statement: str, message: str):
        self._connection = connection
        self._statement = statement
        self._message = message
        self.hits = 0

    def execute(self, sql, *args, **kwargs):
        if sql == self._statement and self.hits == 0:
            self.hits += 1
            raise sqlite3.OperationalError(self._message)
        return self._connection.execute(sql, *args, **kwargs)

    def __getattr__(self, name):
        return getattr(self._connection, name)


def test_reserve_retries_transient_error_at_transaction_boundary(tmp_path, monkeypatch):
    ledger = IngressLedger(str(tmp_path / "transaction-retry.db"))
    original_connect = ledger._connect
    connections = []

    failure_pending = [True]

    def connect_with_one_transient_failure():
        statement = "BEGIN IMMEDIATE" if failure_pending[0] else "NEVER MATCH"
        connection = _ExecuteFailOnce(
            original_connect(),
            statement,
            "attempt to write a readonly database",
        )
        failure_pending[0] = False
        connections.append(connection)
        return connection

    monkeypatch.setattr(ledger, "_connect", connect_with_one_transient_failure)

    async def scenario():
        assert await ledger.reserve("retry-key-00001", "a" * 64) == ("reserved", None)

    asyncio.run(scenario())
    assert len(connections) == 2
    assert connections[0].hits == 1


def test_reserve_does_not_retry_non_transient_operational_error(tmp_path, monkeypatch):
    ledger = IngressLedger(str(tmp_path / "non-transient.db"))
    original_connect = ledger._connect
    connections = []

    def connect_with_non_transient_failure():
        connection = _ExecuteFailOnce(
            original_connect(),
            "BEGIN IMMEDIATE",
            "disk I/O error",
        )
        connections.append(connection)
        return connection

    monkeypatch.setattr(ledger, "_connect", connect_with_non_transient_failure)

    async def scenario():
        with pytest.raises(sqlite3.OperationalError, match="disk I/O error"):
            await ledger.reserve("retry-key-00002", "b" * 64)

    asyncio.run(scenario())
    assert len(connections) == 1
