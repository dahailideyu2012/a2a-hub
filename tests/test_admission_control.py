from a2a_hub.admission_control import evaluate_admission


def evaluate(**changes):
    args = dict(tenant_id="tenant-a", global_in_flight=2, tenant_in_flight=1,
                global_limit=10, tenant_limit=4, queued_tasks=2, queue_limit=20,
                oldest_queue_age_seconds=3, max_queue_age_seconds=30)
    args.update(changes)
    return evaluate_admission(**args)


def test_admits_with_global_tenant_and_queue_capacity():
    result = evaluate()
    assert result["accepted"] is True
    assert result["global_remaining"] == 7
    assert result["tenant_remaining"] == 2


def test_enforces_tenant_and_global_capacity_independently():
    assert evaluate(tenant_in_flight=4)["reason"] == "tenant_capacity_exhausted"
    assert evaluate(global_in_flight=10)["reason"] == "global_capacity_exhausted"


def test_rejects_full_queue_and_queue_age_slo_breach():
    assert evaluate(queued_tasks=20)["reason"] == "queue_capacity_exhausted"
    assert evaluate(oldest_queue_age_seconds=31)["reason"] == "queue_age_slo_exceeded"


def test_validates_bounds_and_boolean_counters():
    import pytest
    with pytest.raises(ValueError, match="global_in_flight"):
        evaluate(global_in_flight=True)
    with pytest.raises(ValueError, match="tenant_limit"):
        evaluate(global_limit=4, tenant_limit=5)
    with pytest.raises(ValueError, match="requested_slots"):
        evaluate(requested_slots=0)
