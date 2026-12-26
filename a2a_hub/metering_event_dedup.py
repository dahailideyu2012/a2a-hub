"""Pure policy for idempotent metering-event ingestion decisions."""
import re

_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
_DIGEST = re.compile(r"^[a-f0-9]{64}$")
_MAX = 2**53 - 1


def classify_metering_event_deduplication(
    *, tenant_id, event_id, payload_digest, occurred_at, received_at, now,
    dedup_window_ms, existing_tenant_id=None, existing_event_id=None,
    existing_payload_digest=None, existing_received_at=None,
):
    """Classify a metering event against one previously-read idempotency record."""
    values = (occurred_at, received_at, now, dedup_window_ms)
    existing = (existing_tenant_id, existing_event_id, existing_payload_digest, existing_received_at)
    if (not isinstance(tenant_id, str) or not _ID.fullmatch(tenant_id)
            or not isinstance(event_id, str) or not _ID.fullmatch(event_id)
            or not isinstance(payload_digest, str) or not _DIGEST.fullmatch(payload_digest)
            or any(isinstance(v, bool) or not isinstance(v, int) or v < 0 or v > _MAX for v in values)
            or dedup_window_ms == 0 or occurred_at > received_at or received_at > now):
        return {"accepted": False, "duplicate": False, "reason": "input_invalid"}

    if all(value is None for value in existing):
        return {"accepted": True, "duplicate": False, "reason": "new_event"}
    if any(value is None for value in existing):
        return {"accepted": False, "duplicate": False, "reason": "existing_record_incomplete"}
    if (not isinstance(existing_tenant_id, str) or not _ID.fullmatch(existing_tenant_id)
            or not isinstance(existing_event_id, str) or not _ID.fullmatch(existing_event_id)
            or not isinstance(existing_payload_digest, str) or not _DIGEST.fullmatch(existing_payload_digest)
            or isinstance(existing_received_at, bool) or not isinstance(existing_received_at, int)
            or existing_received_at < 0 or existing_received_at > _MAX or existing_received_at > now):
        return {"accepted": False, "duplicate": False, "reason": "existing_record_invalid"}
    if existing_tenant_id != tenant_id:
        return {"accepted": False, "duplicate": False, "reason": "tenant_mismatch"}
    if existing_event_id != event_id:
        return {"accepted": True, "duplicate": False, "reason": "new_event"}
    if existing_payload_digest != payload_digest:
        return {"accepted": False, "duplicate": False, "reason": "event_id_payload_conflict"}
    if now - existing_received_at > dedup_window_ms:
        return {"accepted": False, "duplicate": False, "reason": "dedup_record_expired"}
    return {"accepted": True, "duplicate": True, "reason": "duplicate_event"}
