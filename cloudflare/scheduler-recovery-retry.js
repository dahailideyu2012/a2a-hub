function integer(value, name, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(name + " is invalid");
}
export function computeSchedulerRetryDelay(attemptCount, { baseDelaySeconds = 5, maxDelaySeconds = 900 } = {}) {
  integer(attemptCount, "attemptCount", 1, 1000);
  integer(baseDelaySeconds, "baseDelaySeconds", 1, 3600);
  integer(maxDelaySeconds, "maxDelaySeconds", baseDelaySeconds, 86400);
  return Math.min(maxDelaySeconds, baseDelaySeconds * (2 ** Math.min(attemptCount - 1, 30)));
}
export function classifyExpiredSchedulerLease({ status, leaseExpiresAt, now, attemptCount, maxAttempts, baseDelaySeconds = 5, maxDelaySeconds = 900 } = {}) {
  if (status !== "leased") return { action: "ignore", reason: "not_leased" };
  integer(leaseExpiresAt, "leaseExpiresAt"); integer(now, "now");
  integer(attemptCount, "attemptCount", 0, 1000); integer(maxAttempts, "maxAttempts", 1, 1000);
  if (leaseExpiresAt > now) return { action: "wait", reason: "lease_live", retryAt: leaseExpiresAt };
  if (attemptCount >= maxAttempts) return { action: "fail", reason: "attempt_budget_exhausted", retryAt: null };
  const delay = computeSchedulerRetryDelay(Math.max(1, attemptCount), { baseDelaySeconds, maxDelaySeconds });
  const retryAt = now + delay;
  integer(retryAt, "retryAt");
  return { action: "retry", reason: "lease_expired", delaySeconds: delay, retryAt };
}
export function canDispatchScheduledTask({ status, availableAt, now, dependencies = [] } = {}) {
  if (status !== "ready") return { allowed: false, reason: "not_ready" };
  integer(availableAt, "availableAt"); integer(now, "now");
  if (availableAt > now) return { allowed: false, reason: "not_available" };
  if (!Array.isArray(dependencies) || dependencies.length > 100) throw new TypeError("dependencies are invalid");
  if (dependencies.some(item => !item || item.status !== "completed")) return { allowed: false, reason: "dependency_incomplete" };
  return { allowed: true, reason: "ready" };
}
