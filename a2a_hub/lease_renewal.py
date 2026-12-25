"""Bounded lease-renewal decisions for long-running task workers."""


def decide_lease_renewal(*, now, lease_expires_at, renew_before, extension, total_deadline, max_total_deadline):
    values = (now, lease_expires_at, renew_before, extension, total_deadline, max_total_deadline)
    if any(isinstance(x, bool) or not isinstance(x, (int, float)) for x in values):
        return {"action": "reject", "reason": "time_value_invalid"}
    if extension <= 0 or renew_before < 0 or max_total_deadline < total_deadline:
        return {"action": "reject", "reason": "renewal_policy_invalid"}
    if now >= lease_expires_at:
        return {"action": "recover", "reason": "lease_expired", "new_expires_at": None}
    if lease_expires_at - now > renew_before:
        return {"action": "wait", "reason": "renewal_not_due", "new_expires_at": lease_expires_at}
    proposed = min(now + extension, max_total_deadline)
    if proposed <= lease_expires_at or proposed > total_deadline:
        return {"action": "deny", "reason": "total_deadline_reached", "new_expires_at": lease_expires_at}
    return {"action": "renew", "reason": "lease_extended", "new_expires_at": proposed}
