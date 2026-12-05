from __future__ import annotations

import json
import logging

import pytest

from a2a_hub import workbuddy_audit


def test_t283_audit_record_uses_closed_redacted_schema(caplog):
    secret = "super-secret-workbuddy-token"
    caplog.set_level(logging.INFO, logger="a2a_hub.audit.workbuddy")
    workbuddy_audit.emit(
        "handshake", "ok", connector_id="desktop-01", status=200,
        token_fp=workbuddy_audit.fingerprint(secret), duration_ms=17,
    )
    records = [json.loads(record.message) for record in caplog.records]
    assert len(records) == 1
    record = records[0]
    assert set(record) == {
        "event", "outcome", "connector_id", "status", "token_fp", "duration_ms"
    }
    assert record["token_fp"] == workbuddy_audit.fingerprint(secret)
    assert secret not in caplog.text


def test_t283_invalid_audit_event_outcome_and_reason_are_rejected():
    with pytest.raises(ValueError, match="unsupported WorkBuddy audit event"):
        workbuddy_audit.emit(
            "unknown", "ok", connector_id="desktop-01", status=200, token_fp="-"
        )
    with pytest.raises(ValueError, match="unsupported WorkBuddy audit event"):
        workbuddy_audit.emit(
            "claim", "unknown", connector_id="desktop-01", status=200, token_fp="-"
        )
    with pytest.raises(ValueError, match="unsupported WorkBuddy audit reason"):
        workbuddy_audit.emit(
            "claim", "denied", connector_id="desktop-01", status=403,
            token_fp="-", reason="raw-secret-value",
        )


def test_t284_unsafe_connector_identifier_is_redacted_not_logged(caplog):
    caplog.set_level(logging.INFO, logger="a2a_hub.audit.workbuddy")
    workbuddy_audit.emit(
        "heartbeat", "ok", connector_id="desktop\nforged=true",
        status=200, token_fp="-",
    )
    record = json.loads(caplog.records[-1].message)
    assert record["connector_id"] is None
    assert "forged" not in caplog.text


@pytest.mark.parametrize("token", ["", None])
def test_t284_missing_token_fingerprint_is_never_the_token(token):
    assert workbuddy_audit.fingerprint(token) == "-"
