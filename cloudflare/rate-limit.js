const DEFAULT_WINDOW_SECONDS = 60;
const MAX_BUCKET_LENGTH = 100;

export async function consumeRateLimit(db, tenantId, bucket, limit, windowSeconds = DEFAULT_WINDOW_SECONDS, now = Math.floor(Date.now() / 1000)) {
  if (typeof tenantId !== "string" || !tenantId.trim()) throw new TypeError("tenantId is required");
  if (typeof bucket !== "string" || !bucket.trim() || bucket.length > MAX_BUCKET_LENGTH) throw new TypeError("bucket is invalid");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100000) throw new RangeError("limit is invalid");
  if (!Number.isSafeInteger(windowSeconds) || windowSeconds < 1 || windowSeconds > 86400) throw new RangeError("windowSeconds is invalid");
  if (!Number.isSafeInteger(now) || now < 0 || now > Number.MAX_SAFE_INTEGER - windowSeconds) throw new RangeError("now is invalid or window end would exceed the safe integer range");
  const windowStart = Math.floor(now / windowSeconds) * windowSeconds;
  const row = await db.prepare(
    "INSERT INTO api_rate_limits(tenant_id,bucket,window_start,count,updated_at) VALUES(?,?,?,1,?) ON CONFLICT (tenant_id,bucket,window_start) DO UPDATE SET count=api_rate_limits.count+1,updated_at=excluded.updated_at WHERE api_rate_limits.count < ? RETURNING count"
  ).bind(tenantId, bucket, windowStart, now, limit).first();
  if (!row) return { allowed: false, limit, remaining: 0, retryAfter: Math.max(1, windowStart + windowSeconds - now), resetAt: windowStart + windowSeconds };
  return { allowed: true, limit, remaining: Math.max(0, limit - Number(row.count)), retryAfter: 0, resetAt: windowStart + windowSeconds };
}

export async function cleanupRateLimits(db, now = Math.floor(Date.now() / 1000), retentionSeconds = 86400) {
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(retentionSeconds) || retentionSeconds < 60) throw new RangeError("cleanup window is invalid");
  const result = await db.prepare("DELETE FROM api_rate_limits WHERE window_start < ?").bind(now - retentionSeconds).run();
  return Number(result.meta?.changes || 0);
}

export { DEFAULT_WINDOW_SECONDS };
