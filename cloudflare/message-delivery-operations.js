const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DAY = 86400;
const MAX_AGE = 366 * DAY;

function validateTenant(tenantId) {
  if (typeof tenantId !== "string" || !ID.test(tenantId)) throw new TypeError("tenantId is invalid");
}
function validateRange(tenantId, { since, until } = {}) {
  validateTenant(tenantId);
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(until) || until <= since) throw new RangeError("message delivery range is invalid");
  if (until - since > MAX_AGE) throw new RangeError("message delivery range exceeds 366 days");
}
function validateAsOf(tenantId, asOf) {
  validateTenant(tenantId);
  if (!Number.isSafeInteger(asOf) || asOf < 0) throw new RangeError("message delivery asOf is invalid");
}

export async function getMessageDeliveryAgeSummary(db, tenantId, { asOf } = {}) {
  validateAsOf(tenantId, asOf);
  const since = Math.max(0, asOf - MAX_AGE);
  const result = await db.prepare("SELECT status,CASE WHEN (? - created_at)<86400 THEN '0-1d' WHEN (? - created_at)<604800 THEN '1-7d' WHEN (? - created_at)<2592000 THEN '7-30d' ELSE '30d+' END AS age_bucket,COUNT(*) AS outbox_count,MAX(? - created_at) AS maximum_age_seconds FROM delivery_outbox WHERE tenant_id=? AND created_at<=? AND created_at>=? GROUP BY status,age_bucket ORDER BY status ASC,CASE age_bucket WHEN '0-1d' THEN 0 WHEN '1-7d' THEN 1 WHEN '7-30d' THEN 2 ELSE 3 END ASC")
    .bind(asOf, asOf, asOf, asOf, tenantId, asOf, since).all();
  return { asOf, lookbackSeconds: Math.min(asOf, MAX_AGE), groups: (result.results || []).map(row => ({
    status: row.status, ageBucket: row.age_bucket, outboxCount: Number(row.outbox_count || 0),
    maximumAgeSeconds: Number(row.maximum_age_seconds || 0),
  })) };
}

export async function getMessageDeliveryRetryBuckets(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const result = await db.prepare("SELECT status,CASE WHEN COALESCE(attempts,0)=0 THEN '0' WHEN attempts=1 THEN '1' WHEN attempts BETWEEN 2 AND 3 THEN '2-3' ELSE '4+' END AS attempt_bucket,COUNT(*) AS outbox_count,SUM(COALESCE(attempts,0)) AS total_attempts,MAX(COALESCE(attempts,0)) AS maximum_attempts FROM delivery_outbox WHERE tenant_id=? AND created_at>=? AND created_at<? GROUP BY status,attempt_bucket ORDER BY status ASC,CASE attempt_bucket WHEN '0' THEN 0 WHEN '1' THEN 1 WHEN '2-3' THEN 2 ELSE 3 END ASC")
    .bind(tenantId, since, until).all();
  return { period: { since, until }, groups: (result.results || []).map(row => ({
    status: row.status, attemptBucket: row.attempt_bucket, outboxCount: Number(row.outbox_count || 0),
    totalAttempts: Number(row.total_attempts || 0), maximumAttempts: Number(row.maximum_attempts || 0),
  })) };
}

export async function getMessageDeliveryUpdatesDaily(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const result = await db.prepare("SELECT strftime('%Y-%m-%d',updated_at,'unixepoch') AS day,status,COUNT(*) AS outbox_count,MIN(updated_at) AS first_updated_at,MAX(updated_at) AS last_updated_at FROM delivery_outbox WHERE tenant_id=? AND updated_at>=? AND updated_at<? GROUP BY day,status ORDER BY day ASC,status ASC")
    .bind(tenantId, since, until).all();
  return { period: { since, until }, days: (result.results || []).map(row => ({
    day: row.day, status: row.status, outboxCount: Number(row.outbox_count || 0),
    firstUpdatedAt: row.first_updated_at, lastUpdatedAt: row.last_updated_at,
  })) };
}
