from a2a_hub.delivery_receipts import classify_delivery_receipt


def call(**overrides):
    args = dict(message_id="m1", expected_message_id="m1", receipt_id="r1", seen_receipt_ids=[], outcome="retryable_failure", attempt=1, max_attempts=3)
    args.update(overrides)
    return classify_delivery_receipt(**args)


def test_retry_then_dead_letter_at_attempt_limit():
    assert call()["next_attempt"] == 2
    assert call(attempt=3)["action"] == "dead_letter"


def test_ack_and_duplicate_receipt_are_idempotent():
    assert call(outcome="delivered")["action"] == "ack"
    assert call(seen_receipt_ids=["r1"])["reason"] == "duplicate_receipt"


def test_rejects_wrong_message_and_permanent_failure_dead_letters():
    assert call(message_id="other")["reason"] == "message_mismatch"
    assert call(outcome="permanent_failure")["action"] == "dead_letter"
