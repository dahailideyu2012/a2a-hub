const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const safe = value => Number.isSafeInteger(value) && value >= 0;

/** Proposes a bounded lease renewal; the caller must persist it conditionally. */
export function evaluateTaskLeaseRenewal({
  tenantId, taskId, status, now, leaseExpiresAt, taskDeadlineAt,
  renewalLeadMs, requestedExtensionMs, maxExtensionMs,
  renewalCount = 0, maxRenewals = 1, generation, expectedGeneration
} = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId) ||
      typeof taskId !== "string" || !ID.test(taskId) ||
      !["claimed", "running"].includes(status) ||
      ![now, leaseExpiresAt, taskDeadlineAt, renewalLeadMs, requestedExtensionMs,
        maxExtensionMs, renewalCount, maxRenewals, generation, expectedGeneration].every(safe) ||
      renewalLeadMs < 1 || requestedExtensionMs < 1 || maxExtensionMs < 1 ||
      maxRenewals < 1 || renewalCount > maxRenewals ||
      generation !== expectedGeneration || generation === Number.MAX_SAFE_INTEGER ||
      leaseExpiresAt > taskDeadlineAt)
    return Object.freeze({ renewed: false, reason: "input_invalid" });

  if (now >= taskDeadlineAt)
    return Object.freeze({ renewed: false, reason: "task_deadline_exceeded" });
  if (now >= leaseExpiresAt)
    return Object.freeze({ renewed: false, reason: "lease_expired" });
  if (now < leaseExpiresAt - renewalLeadMs)
    return Object.freeze({ renewed: false, reason: "renewal_window_not_open" });
  if (renewalCount >= maxRenewals)
    return Object.freeze({ renewed: false, reason: "renewal_budget_exhausted" });

  const extension = Math.min(requestedExtensionMs, maxExtensionMs);
  if (now > Number.MAX_SAFE_INTEGER - extension || leaseExpiresAt > Number.MAX_SAFE_INTEGER - maxExtensionMs)
    return Object.freeze({ renewed: false, reason: "timestamp_overflow" });
  const nextExpiresAt = Math.min(now + extension, leaseExpiresAt + maxExtensionMs, taskDeadlineAt);
  if (nextExpiresAt <= leaseExpiresAt)
    return Object.freeze({ renewed: false, reason: "no_extension_available" });
  return Object.freeze({ renewed: true, reason: "lease_renewal_allowed",
    nextExpiresAt, nextRenewalCount: renewalCount + 1, nextGeneration: generation + 1 });
}
