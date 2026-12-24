const MAX_TTL_SECONDS = 3600;
const MAX_STALE_SECONDS = 86400;

function integer(value, name, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(name + " is invalid");
  }
}

export function decideAgentCardRefresh(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("input is invalid");
  }
  const {
    now, fetchedAt, ttlSeconds, etag = null, lastFailureAt = null,
    force = false, refreshFailures = 0
  } = input;
  integer(now, "now");
  integer(fetchedAt, "fetchedAt");
  integer(ttlSeconds, "ttlSeconds", 1, MAX_TTL_SECONDS);
  integer(refreshFailures, "refreshFailures", 0, 100);
  if (lastFailureAt !== null) integer(lastFailureAt, "lastFailureAt");
  if (typeof force !== "boolean") throw new TypeError("force is invalid");
  if (etag !== null && (typeof etag !== "string" || etag.length > 512 || /[\r\n]/.test(etag))) {
    throw new TypeError("etag is invalid");
  }
  if (fetchedAt > now) throw new RangeError("fetchedAt is in the future");

  const age = now - fetchedAt;
  if (!force && age < ttlSeconds) {
    return { action: "use_cached", reason: "fresh", ageSeconds: age, ifNoneMatch: null };
  }
  const retryDelay = Math.min(300, 2 ** Math.min(refreshFailures, 8));
  if (!force && lastFailureAt !== null && now - lastFailureAt < retryDelay) {
    const staleAllowed = age <= ttlSeconds + MAX_STALE_SECONDS;
    return {
      action: staleAllowed ? "use_stale" : "defer",
      reason: "refresh_backoff",
      ageSeconds: age,
      retryAt: lastFailureAt + retryDelay,
      ifNoneMatch: null
    };
  }
  return {
    action: "refresh",
    reason: force ? "forced" : "expired",
    ageSeconds: age,
    ifNoneMatch: etag
  };
}
