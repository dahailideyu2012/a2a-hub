"""Pure tenant-scoped usage event accounting with idempotency protection."""

def apply_usage_event(ledger, event):
    if not isinstance(ledger, dict) or not isinstance(event, dict):
        return {"accepted": False, "reason": "input_invalid", "ledger": ledger}
    tenant, event_id, units = event.get("tenant_id"), event.get("event_id"), event.get("units")
    metric = event.get("metric")
    if not isinstance(tenant, str) or not tenant.strip() or not isinstance(event_id, str) or not event_id.strip():
        return {"accepted": False, "reason": "identity_invalid", "ledger": ledger}
    if not isinstance(metric, str) or not metric.strip() or isinstance(units, bool) or not isinstance(units, int) or units <= 0:
        return {"accepted": False, "reason": "usage_invalid", "ledger": ledger}
    events = ledger.get("events", {})
    totals = ledger.get("totals", {})
    if not isinstance(events, dict) or not isinstance(totals, dict):
        return {"accepted": False, "reason": "ledger_invalid", "ledger": ledger}
    key = tenant + ":" + event_id
    canonical = (metric, units)
    if key in events:
        if tuple(events[key]) == canonical:
            return {"accepted": True, "reason": "duplicate_ignored", "ledger": ledger}
        return {"accepted": False, "reason": "event_conflict", "ledger": ledger}
    next_events = dict(events)
    next_totals = dict(totals)
    total_key = tenant + ":" + metric
    next_events[key] = canonical
    next_totals[total_key] = next_totals.get(total_key, 0) + units
    return {"accepted": True, "reason": "usage_recorded", "ledger": {"events": next_events, "totals": next_totals}}
