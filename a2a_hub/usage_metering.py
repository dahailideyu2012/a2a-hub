"""Pure tenant-scoped usage event accounting with collision-safe idempotency keys."""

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
    key = (tenant, event_id)
    canonical = (metric, units)
    if key in events:
        try:
            existing = tuple(events[key])
        except TypeError:
            return {"accepted": False, "reason": "ledger_invalid", "ledger": ledger}
        if existing == canonical:
            return {"accepted": True, "reason": "duplicate_ignored", "ledger": ledger}
        return {"accepted": False, "reason": "event_conflict", "ledger": ledger}
    next_events = dict(events)
    next_totals = dict(totals)
    total_key = (tenant, metric)
    current_total = next_totals.get(total_key, 0)
    if isinstance(current_total, bool) or not isinstance(current_total, int) or current_total < 0:
        return {"accepted": False, "reason": "ledger_invalid", "ledger": ledger}
    next_events[key] = canonical
    next_totals[total_key] = current_total + units
    return {"accepted": True, "reason": "usage_recorded", "ledger": {"events": next_events, "totals": next_totals}}
