const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const integer = value => Number.isSafeInteger(value) && value >= 0;

/** Calculates a bounded execution budget; it does not start, cancel, or persist a task. */
export function evaluateTaskDeadlineBudget({ taskId, tenantId, createdAt, deadlineAt, now, startedAt = null, maxRuntimeMs, safetyMarginMs = 0 } = {}) {
  if (typeof taskId !== "string" || !ID.test(taskId) || typeof tenantId !== "string" || !ID.test(tenantId) ||
      ![createdAt, deadlineAt, now, maxRuntimeMs, safetyMarginMs].every(integer) ||
      (startedAt !== null && !integer(startedAt)) || deadlineAt < createdAt ||
      maxRuntimeMs <= 0 || safetyMarginMs > maxRuntimeMs) {
    return Object.freeze({ allowed: false, reason: "input_invalid" });
  }
  if (now < createdAt) return Object.freeze({ allowed: false, reason: "future_task" });
  if (now >= deadlineAt) return Object.freeze({ allowed: false, reason: "deadline_exceeded", remainingMs: 0 });
  if (startedAt !== null && (startedAt < createdAt || startedAt > now)) return Object.freeze({ allowed: false, reason: "start_time_invalid" });
  const elapsed = startedAt === null ? 0 : now - startedAt;
  const runtimeRemaining = Math.max(0, maxRuntimeMs - elapsed);
  const deadlineRemaining = deadlineAt - now;
  const usableMs = Math.max(0, Math.min(runtimeRemaining, deadlineRemaining) - safetyMarginMs);
  if (usableMs === 0) return Object.freeze({ allowed: false, reason: "runtime_budget_exhausted", remainingMs: 0 });
  return Object.freeze({ allowed: true, reason: "budget_available", remainingMs: usableMs, expiresAt: now + usableMs });
}
