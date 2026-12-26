const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const safe = value => Number.isSafeInteger(value) && value >= 0;

/** Classifies one task admission against caller-supplied scheduler capacity snapshots. */
export function evaluateSchedulerTenantAdmission({
  tenantId, queueDepth, maxQueueDepth, tenantQueued, tenantQueueLimit,
  activeCount, maxConcurrent
} = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId) ||
      ![queueDepth, maxQueueDepth, tenantQueued, tenantQueueLimit, activeCount, maxConcurrent].every(safe) ||
      maxQueueDepth < 1 || tenantQueueLimit < 1 || maxConcurrent < 1 ||
      queueDepth > maxQueueDepth || tenantQueued > tenantQueueLimit || activeCount > maxConcurrent)
    return Object.freeze({ admitted: false, reason: "input_invalid" });
  if (activeCount < maxConcurrent)
    return Object.freeze({ admitted: true, placement: "execute", reason: "execution_capacity_available" });
  if (queueDepth >= maxQueueDepth)
    return Object.freeze({ admitted: false, reason: "global_queue_capacity_exhausted" });
  if (tenantQueued >= tenantQueueLimit)
    return Object.freeze({ admitted: false, reason: "tenant_queue_quota_exhausted" });
  return Object.freeze({ admitted: true, placement: "queue", reason: "queued_within_capacity" });
}
