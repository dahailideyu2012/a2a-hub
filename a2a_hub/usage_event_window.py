"""Deterministic classification of usage events against a billing window."""
import re

_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
_MAX = 2**53 - 1


def classify_usage_event_window(*, tenant_id, event_id, occurred_at, window_start, window_end, now, allowed_lateness_ms=0):
    """Classify an event timestamp; does not persist, aggregate or bill the event."""
    values = (occurred_at, window_start, window_end, now, allowed_lateness_ms)
    if (not isinstance(tenant_id, str) or not _ID.fullmatch(tenant_id)
            or not isinstance(event_id, str) or not _ID.fullmatch(event_id)
            or any(isinstance(v, bool) or not isinstance(v, int) or v < 0 or v > _MAX for v in values)
            or window_end <= window_start):
        return {"status": "invalid", "reason": "input_invalid"}
    if occurred_at > now:
        return {"status": "invalid", "reason": "event_from_future"}
    if occurred_at < window_start:
        return {"status": "outside", "reason": "before_window"}
    if occurred_at >= window_end:
        if occurred_at - window_end <= allowed_lateness_ms:
            return {"status": "late", "reason": "within_allowed_lateness"}
        return {"status": "outside", "reason": "after_window"}
    return {"status": "accepted", "reason": "within_window"}
