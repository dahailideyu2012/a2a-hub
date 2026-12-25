from a2a_hub.task_retry_policy import decide_task_retry


def decide(**overrides):
    args = dict(task_id="task-a", attempt=1, max_attempts=5, failure_class="transient", now=100)
    args.update(overrides)
    return decide_task_retry(**args)


def test_transient_failures_get_bounded_exponential_retry():
    first = decide()
    second = decide(attempt=2)
    assert first["retry"] and first["attempt"] == 2
    assert second["retry"] and second["attempt"] == 3
    assert first["delay_seconds"] <= second["delay_seconds"]
    assert second["retry_at"] == 100 + second["delay_seconds"]


def test_jitter_is_deterministic_for_task_and_attempt():
    args = dict(task_id="task-a", attempt=2, max_attempts=5, failure_class="rate_limited", now=50)
    assert decide_task_retry(**args) == decide_task_retry(**args)
    assert decide_task_retry(**{**args, "task_id": "task-b"})["delay_seconds"] != decide_task_retry(**args)["delay_seconds"]


def test_non_retryable_and_exhausted_failures_stop():
    for kind in ("permanent", "cancelled", "validation"):
        assert decide(failure_class=kind)["retry"] is False
    assert decide(attempt=5)["reason"] == "attempt_budget_exhausted"


def test_retry_delay_caps_and_inputs_are_validated():
    result = decide(attempt=9, max_attempts=10, base_delay_seconds=10, max_delay_seconds=60)
    assert 1 <= result["delay_seconds"] <= 60
    import pytest
    with pytest.raises(ValueError, match="task_id"):
        decide(task_id="../bad")
    with pytest.raises(ValueError, match="jitter_percent"):
        decide(jitter_percent=80)
