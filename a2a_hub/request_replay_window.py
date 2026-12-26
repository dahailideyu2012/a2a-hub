"""Deterministic timestamp freshness policy for signed requests."""
import re

_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
_MAX = 2**53 - 1


def evaluate_request_replay_window(*, tenant_id, audience, nonce, signed_at, now, max_skew_ms, nonce_ttl_ms):
    """Return whether a signed request timestamp is fresh; nonce storage remains caller-owned."""
    if (not isinstance(tenant_id, str) or not _ID.fullmatch(tenant_id)
            or not isinstance(audience, str) or not _ID.fullmatch(audience)
            or not isinstance(nonce, str) or not _ID.fullmatch(nonce)
            or any(isinstance(v, bool) or not isinstance(v, int) or v < 0 or v > _MAX
                   for v in (signed_at, now, max_skew_ms, nonce_ttl_ms))
            or max_skew_ms == 0 or nonce_ttl_ms == 0):
        return {"accepted": False, "reason": "input_invalid"}
    if abs(signed_at - now) > max_skew_ms:
        return {"accepted": False, "reason": "request_stale"}
    expires_at = signed_at + nonce_ttl_ms
    if expires_at > _MAX:
        return {"accepted": False, "reason": "expiry_overflow"}
    if now >= expires_at:
        return {"accepted": False, "reason": "nonce_window_expired"}
    return {"accepted": True, "reason": "fresh", "nonceExpiresAt": expires_at}
