function integer(value, name, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(name + " is invalid");
}
export function decideSchedulerLeaseRenewal(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("input is invalid");
  const {
    now, leaseStartedAt, leaseExpiresAt, generation, expectedGeneration,
    requestedTtlSeconds, maxTtlSeconds = 300, renewBeforeSeconds = 30,
    maxLeaseDurationSeconds = 3600
  } = input;
  integer(now, "now");
  integer(leaseStartedAt, "leaseStartedAt");
  integer(leaseExpiresAt, "leaseExpiresAt");
  integer(generation, "generation", 1, Number.MAX_SAFE_INTEGER - 1);
  integer(expectedGeneration, "expectedGeneration", 1);
  integer(requestedTtlSeconds, "requestedTtlSeconds", 1, 86400);
  integer(maxTtlSeconds, "maxTtlSeconds", 1, 86400);
  integer(renewBeforeSeconds, "renewBeforeSeconds", 0, 86400);
  integer(maxLeaseDurationSeconds, "maxLeaseDurationSeconds", 1, 86400);
  if (leaseStartedAt > now || leaseExpiresAt <= leaseStartedAt) throw new RangeError("lease timestamps are invalid");
  if (generation !== expectedGeneration) return { action: "reject", reason: "stale_generation", expiresAt: leaseExpiresAt };
  if (now >= leaseExpiresAt) return { action: "reject", reason: "lease_expired", expiresAt: leaseExpiresAt };
  if (leaseExpiresAt - now > renewBeforeSeconds) {
    return { action: "wait", reason: "renewal_not_due", expiresAt: leaseExpiresAt };
  }
  const hardExpiry = leaseStartedAt + maxLeaseDurationSeconds;
  const nextExpiry = Math.min(now + Math.min(requestedTtlSeconds, maxTtlSeconds), hardExpiry);
  if (!Number.isSafeInteger(nextExpiry)) throw new RangeError("renewal expiry exceeds safe integer range");
  if (nextExpiry <= now || nextExpiry <= leaseExpiresAt) {
    return { action: "reject", reason: "maximum_lease_duration_reached", expiresAt: leaseExpiresAt };
  }
  return {
    action: "renew",
    reason: null,
    expiresAt: nextExpiry,
    nextGeneration: generation + 1,
    ttlSeconds: nextExpiry - now
  };
}
