from __future__ import annotations

import json
import logging

import pytest

from a2a_hub import workbuddy_audit


def test_audit_reason_is_optional_and_duration_is_clamped(caplog):
    caplog.set_level(logging.INFO, logger="a2a_hub.audit.workbuddy")
    workbuddy_audit.emit(
        "callback_retry",
        "unavailable",
        connector_id="desktop-02",
        status="503",
        token_fp="-",
        duration_ms=-17,
        reason="unavailable",
    )

    record = json.loads(caplog.records[-1].message)
    assert record["reason"] == "unavailable"
    assert record["duration_ms"] == 0
    assert record["status"] == 503
    assert set(record) == {
        "event", "outcome", "connector_id", "status",
        "token_fp", "duration_ms", "reason",
    }


@pytest.mark.parametrize("fingerprint", ["secret", "1234567", "1234567g", "123456789"])
def test_audit_rejects_noncanonical_token_fingerprint(fingerprint):
    with pytest.raises(ValueError, match="invalid token fingerprint"):
        workbuddy_audit.emit(
            "heartbeat",
            "ok",
            connector_id="desktop-01",
            status=200,
            token_fp=fingerprint,
        )


def test_audit_does_not_log_arbitrary_reason_or_connector_payload(caplog):
    caplog.set_level(logging.INFO, logger="a2a_hub.audit.workbuddy")
    with pytest.raises(ValueError, match="unsupported WorkBuddy audit reason"):
        workbuddy_audit.emit(
            "claim",
            "denied",
            connector_id="desktop-01",
            status=403,
            token_fp="-",
            reason="raw payload: bearer secret",
        )
    assert caplog.records == []
