"""Idempotent receipt classification for reliable message delivery."""


def classify_delivery_receipt(*, message_id, expected_message_id, receipt_id, seen_receipt_ids, outcome, attempt, max_attempts):
    if not all(isinstance(x, str) and x.strip() for x in (message_id, expected_message_id, receipt_id)):
        return {"action": "reject", "reason": "identifier_invalid"}
    if not isinstance(seen_receipt_ids, (set, frozenset, list, tuple)):
        return {"action": "reject", "reason": "receipt_history_invalid"}
    if isinstance(attempt, bool) or not isinstance(attempt, int) or isinstance(max_attempts, bool) or not isinstance(max_attempts, int) or attempt < 1 or max_attempts < 1:
        return {"action": "reject", "reason": "attempt_budget_invalid"}
    if message_id != expected_message_id:
        return {"action": "reject", "reason": "message_mismatch"}
    if receipt_id in seen_receipt_ids:
        return {"action": "ignore", "reason": "duplicate_receipt"}
    if outcome == "delivered":
        return {"action": "ack", "reason": "delivery_confirmed", "receipt_id": receipt_id}
    if outcome == "retryable_failure":
        if attempt >= max_attempts:
            return {"action": "dead_letter", "reason": "attempt_budget_exhausted", "receipt_id": receipt_id}
        return {"action": "retry", "reason": "transient_delivery_failure", "next_attempt": attempt + 1, "receipt_id": receipt_id}
    if outcome == "permanent_failure":
        return {"action": "dead_letter", "reason": "permanent_delivery_failure", "receipt_id": receipt_id}
    return {"action": "reject", "reason": "outcome_invalid"}
