"""Freshness policy for authenticated webhook timestamps."""
import re

_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
_MAX = 2**53 - 1


def evaluate_webhook_timestamp(*, tenant_id, key_id, signed_at, now, max_skew_ms, key_valid_from, key_valid_until):
    """Check timestamp freshness and key validity after cryptographic signature verification."""
    values = (signed_at, now, max_skew_ms, key_valid_from, key_valid_until)
    if (not isinstance(tenant_id, str) or not _ID.fullmatch(tenant_id)
            or not isinstance(key_id, str) or not _ID.fullmatch(key_id)
            or any(isinstance(v, bool) or not isinstance(v, int) or v < 0 or v > _MAX for v in values)
            or max_skew_ms == 0 or key_valid_until <= key_valid_from):
        return {"accepted": False, "reason": "input_invalid"}
    if signed_at < key_valid_from or signed_at >= key_valid_until:
        return {"accepted": False, "reason": "key_outside_validity"}
    if abs(signed_at - now) > max_skew_ms:
        return {"accepted": False, "reason": "timestamp_stale"}
    return {"accepted": True, "reason": "timestamp_fresh", "key_id": key_id}
