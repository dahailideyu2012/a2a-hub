const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const safe = value => Number.isSafeInteger(value) && value >= 0;
const STATES = new Set(["pending", "retryable_failure", "delivered", "permanent_failure", "dead_letter"]);
const OUTCOMES = new Set(["delivered", "retryable_failure", "permanent_failure"]);

/** Evaluates a delivery receipt transition; it does not persist or publish a message. */
export function evaluateDeliveryReceiptTransition({
  tenantId, messageId, receiptId, currentState = "pending",
  outcome, attempt = 1, maxAttempts = 1, lastReceiptId = null, lastOutcome = null
} = {}) {
  if (![tenantId, messageId, receiptId].every(value => typeof value === "string" && ID.test(value)) ||
      !STATES.has(currentState) || !OUTCOMES.has(outcome) ||
      ![attempt, maxAttempts].every(safe) || attempt < 1 || maxAttempts < 1 || attempt > maxAttempts ||
      (lastReceiptId !== null && (typeof lastReceiptId !== "string" || !ID.test(lastReceiptId))) ||
      (lastOutcome !== null && !OUTCOMES.has(lastOutcome)) ||
      ((lastReceiptId === null) !== (lastOutcome === null)))
    return Object.freeze({ accepted: false, reason: "input_invalid" });
  if (lastReceiptId === receiptId) {
    if (lastOutcome === outcome)
      return Object.freeze({ accepted: true, duplicate: true, reason: "duplicate_receipt", nextState: currentState });
    return Object.freeze({ accepted: false, reason: "receipt_id_conflict" });
  }
  if (["delivered", "permanent_failure", "dead_letter"].includes(currentState))
    return Object.freeze({ accepted: false, reason: "terminal_state" });
  let nextState = outcome;
  let reason = "receipt_applied";
  if (outcome === "retryable_failure" && attempt >= maxAttempts) {
    nextState = "dead_letter";
    reason = "attempt_budget_exhausted";
  }
  return Object.freeze({ accepted: true, duplicate: false, reason, nextState, receiptId, outcome });
}
