const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const safe = value => Number.isSafeInteger(value) && value >= 0;

/** Computes a bounded retry time without publishing or mutating a message. */
export function evaluateMessageRetrySchedule({
  tenantId, messageId, now, lastAttemptAt, deadlineAt,
  attempt, maxAttempts, baseDelayMs, maxDelayMs
} = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId) ||
      typeof messageId !== "string" || !ID.test(messageId) ||
      ![now, lastAttemptAt, deadlineAt, attempt, maxAttempts, baseDelayMs, maxDelayMs].every(safe) ||
      attempt < 1 || maxAttempts < 1 || attempt > maxAttempts ||
      baseDelayMs < 1 || maxDelayMs < baseDelayMs ||
      lastAttemptAt > now || now >= deadlineAt)
    return Object.freeze({ scheduled: false, reason: "input_invalid" });
  if (attempt >= maxAttempts)
    return Object.freeze({ scheduled: false, reason: "attempt_budget_exhausted" });

  let delay = Math.min(baseDelayMs, maxDelayMs);
  for (let index = 1; index < attempt && delay < maxDelayMs; index += 1) {
    delay = delay > Math.floor(maxDelayMs / 2) ? maxDelayMs : Math.min(delay * 2, maxDelayMs);
  }
  if (now > Number.MAX_SAFE_INTEGER - delay)
    return Object.freeze({ scheduled: false, reason: "timestamp_overflow" });
  const retryAt = now + delay;
  if (retryAt >= deadlineAt)
    return Object.freeze({ scheduled: false, reason: "retry_after_deadline" });
  return Object.freeze({ scheduled: true, reason: "retry_scheduled", retryAt,
    nextAttempt: attempt + 1, delayMs: delay });
}
