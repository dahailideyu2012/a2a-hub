const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const transitions = Object.freeze({
  queued: ["sent","failed"],
  sent: ["delivered","failed"],
  delivered: ["read"],
  read: [],
  failed: ["queued"]
});

/** Evaluates monotonic delivery receipt transitions; callers must persist them atomically. */
export function evaluateMessageReceiptTransition({ tenantId, messageId, currentStatus, nextStatus, attempt = 1, maxAttempts = 1 } = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId) || typeof messageId !== "string" || !ID.test(messageId) ||
      !Object.hasOwn(transitions,currentStatus) || !Object.hasOwn(transitions,nextStatus) ||
      !Number.isSafeInteger(attempt) || attempt < 1 || !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || attempt > maxAttempts) {
    return Object.freeze({ accepted: false, reason: "input_invalid" });
  }
  if (currentStatus === nextStatus) return Object.freeze({ accepted: true, duplicate: true, reason: "already_at_status", status: currentStatus });
  if (!transitions[currentStatus].includes(nextStatus)) return Object.freeze({ accepted: false, reason: "transition_invalid" });
  if (currentStatus === "failed" && (attempt >= maxAttempts)) return Object.freeze({ accepted: false, reason: "attempts_exhausted" });
  return Object.freeze({ accepted: true, duplicate: false, reason: "transition_allowed", status: nextStatus,
    nextAttempt: currentStatus === "failed" ? attempt + 1 : attempt });
}
