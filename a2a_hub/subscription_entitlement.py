"""Pure subscription entitlement window classifier."""
import re

_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
_MAX = 2**53 - 1


def classify_subscription_entitlement(*, tenant_id, subscription_id, status, starts_at, ends_at, now, grace_until=None):
    """Classify time-window entitlement; does not read or mutate subscription records."""
    times = (starts_at, ends_at, now) if grace_until is None else (starts_at, ends_at, now, grace_until)
    if (not isinstance(tenant_id, str) or not _ID.fullmatch(tenant_id)
            or not isinstance(subscription_id, str) or not _ID.fullmatch(subscription_id)
            or status not in {"active", "grace", "cancelled", "suspended"}
            or any(isinstance(v, bool) or not isinstance(v, int) or v < 0 or v > _MAX for v in times)
            or ends_at <= starts_at or (grace_until is not None and grace_until < ends_at)):
        return {"entitled": False, "reason": "input_invalid"}
    if status == "suspended":
        return {"entitled": False, "reason": "suspended"}
    if now < starts_at:
        return {"entitled": False, "reason": "not_yet_active"}
    if status == "active" and now < ends_at:
        return {"entitled": True, "reason": "active"}
    if status in {"active", "grace"} and grace_until is not None and now < grace_until:
        return {"entitled": True, "reason": "grace_period"}
    return {"entitled": False, "reason": "expired"}
