import pytest
from a2a_hub.billing_consistency import ApplyResult, BillingEvent, BillingEventLedger

def test_duplicate_and_out_of_order_events_do_not_regress_state():
    ledger = BillingEventLedger()
    newest = BillingEvent("evt-2", "sub-1", 200, "active")
    assert ledger.apply(newest) == ApplyResult.APPLIED
    assert ledger.apply(newest) == ApplyResult.DUPLICATE
    assert ledger.apply(BillingEvent("evt-1", "sub-1", 100, "past_due")) == ApplyResult.STALE
    assert ledger.get("sub-1").status == "active"

def test_same_timestamp_uses_stable_event_id_tiebreaker():
    ledger = BillingEventLedger()
    assert ledger.apply(BillingEvent("evt-b", "sub", 100, "active")) == ApplyResult.APPLIED
    assert ledger.apply(BillingEvent("evt-a", "sub", 100, "canceled")) == ApplyResult.STALE

def test_invalid_event_rejected():
    with pytest.raises(ValueError):
        BillingEventLedger().apply(BillingEvent("", "sub", 1, "active"))
