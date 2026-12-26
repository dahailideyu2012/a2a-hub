const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const safe = value => Number.isSafeInteger(value) && value >= 0;

/** Classifies whether an expired task execution may be recovered; performs no scheduling. */
export function evaluateTaskTimeoutRecovery({
  tenantId, taskId, status, now, leaseExpiresAt, deadlineAt,
  attempt, maxAttempts, recoveryCount = 0, maxRecoveries = 1,
  cancellationRequested = false
} = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId) ||
      typeof taskId !== "string" || !ID.test(taskId) ||
      !["claimed", "running", "succeeded", "failed", "cancelled"].includes(status) ||
      ![now, leaseExpiresAt, deadlineAt, attempt, maxAttempts, recoveryCount, maxRecoveries].every(safe) ||
      attempt < 1 || maxAttempts < 1 || attempt > maxAttempts ||
      recoveryCount > maxRecoveries || typeof cancellationRequested !== "boolean")
    return Object.freeze({ recoverable: false, reason: "input_invalid" });
  if (["succeeded", "failed", "cancelled"].includes(status))
    return Object.freeze({ recoverable: false, reason: "terminal_task" });
  if (cancellationRequested) return Object.freeze({ recoverable: false, reason: "cancellation_requested" });
  if (now >= deadlineAt) return Object.freeze({ recoverable: false, reason: "task_deadline_exceeded" });
  if (now < leaseExpiresAt) return Object.freeze({ recoverable: false, reason: "lease_still_active" });
  if (attempt >= maxAttempts) return Object.freeze({ recoverable: false, reason: "attempt_budget_exhausted" });
  if (recoveryCount >= maxRecoveries) return Object.freeze({ recoverable: false, reason: "recovery_budget_exhausted" });
  return Object.freeze({ recoverable: true, reason: "recovery_allowed", nextAttempt: attempt + 1, nextRecoveryCount: recoveryCount + 1 });
}
