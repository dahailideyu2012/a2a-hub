const id = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;

/** Determines whether another task attempt may begin; it does not enqueue or lease work. */
export function evaluateTaskRetryEligibility({ taskId, tenantId, attempt, maxAttempts, now, nextRetryAt, deadlineAt, leaseExpiresAt = null, retryable = true } = {}) {
  if (!id(taskId) || !id(tenantId) || ![attempt,maxAttempts,now,nextRetryAt,deadlineAt].every(integer) ||
      (leaseExpiresAt !== null && !integer(leaseExpiresAt)) || typeof retryable !== "boolean" ||
      attempt < 1 || maxAttempts < 1 || attempt > maxAttempts || deadlineAt < 0 || nextRetryAt < 0) {
    return Object.freeze({ eligible: false, reason: "input_invalid" });
  }
  if (!retryable) return Object.freeze({ eligible: false, reason: "not_retryable" });
  if (attempt >= maxAttempts) return Object.freeze({ eligible: false, reason: "attempts_exhausted" });
  if (now >= deadlineAt) return Object.freeze({ eligible: false, reason: "deadline_exceeded" });
  if (leaseExpiresAt !== null && now < leaseExpiresAt) return Object.freeze({ eligible: false, reason: "lease_active", retryAt: leaseExpiresAt });
  if (now < nextRetryAt) return Object.freeze({ eligible: false, reason: "backoff_active", retryAt: nextRetryAt });
  return Object.freeze({ eligible: true, reason: "retry_allowed", nextAttempt: attempt + 1, retryAt: now });
}
