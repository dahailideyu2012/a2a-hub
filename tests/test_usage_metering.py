from a2a_hub.usage_metering import apply_usage_event


def event(**overrides):
    value = dict(tenant_id="t1", event_id="e1", metric="tokens", units=25)
    value.update(overrides)
    return value


def test_records_usage_and_ignores_exact_replay():
    first = apply_usage_event({"events": {}, "totals": {}}, event())
    again = apply_usage_event(first["ledger"], event())
    assert first["ledger"]["totals"][("t1", "tokens")] == 25
    assert again["reason"] == "duplicate_ignored"
    assert again["ledger"] == first["ledger"]


def test_isolates_tenants_and_rejects_event_id_conflicts():
    first = apply_usage_event({"events": {}, "totals": {}}, event())
    other = apply_usage_event(first["ledger"], event(tenant_id="t2"))
    assert other["ledger"]["totals"][("t2", "tokens")] == 25
    assert apply_usage_event(first["ledger"], event(units=26))["reason"] == "event_conflict"


def test_composite_keys_cannot_collide_across_tenant_boundaries():
    first = apply_usage_event({"events": {}, "totals": {}}, event(tenant_id="a:b", event_id="c"))
    second = apply_usage_event(first["ledger"], event(tenant_id="a", event_id="b:c"))
    assert second["reason"] == "usage_recorded"
    assert len(second["ledger"]["events"]) == 2


def test_rejects_invalid_or_nonpositive_usage():
    assert apply_usage_event({}, event(units=0))["reason"] == "usage_invalid"
    assert apply_usage_event({}, event(tenant_id=" "))["reason"] == "identity_invalid"
