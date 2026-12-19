const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DAY = 86400;

function validateRange(tenantId, { since, until } = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId)) throw new TypeError("tenantId is invalid");
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(until) || until <= since) throw new RangeError("message delivery range is invalid");
  if (until - since > 366 * DAY) throw new RangeError("message delivery range exceeds 366 days");
}
function validateAsOf(tenantId, asOf) {
  if (typeof tenantId !== "string" || !ID.test(tenantId)) throw new TypeError("tenantId is invalid");
  if (!Number.isSafeInteger(asOf) || asOf < 7 * DAY) throw new RangeError("message delivery asOf is invalid");
}
export async function getMessageDeliveryRetryBuckets(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const result = await db.prepare("SELECT o.status,CASE WHEN o.attempts=0 THEN '0' WHEN o.attempts=1 THEN '1' WHEN o.attempts<=3 THEN '2-3' WHEN o.attempts<=7 THEN '4-7' ELSE '8+' END AS retry_bucket,COUNT(*) AS outbox_count,SUM(o.attempts) AS total_attempts,MIN(o.created_at) AS first_created_at,MAX(o.updated_at) AS last_updated_at FROM delivery_outbox o INNER JOIN messages m ON m.tenant_id=o.tenant_id AND m.id=o.message_id WHERE m.tenant_id=? AND o.created_at>=? AND o.created_at<? GROUP BY o.status,retry_bucket ORDER BY o.status ASC,CASE retry_bucket WHEN '0' THEN 0 WHEN '1' THEN 1 WHEN '2-3' THEN 2 WHEN '4-7' THEN 3 ELSE 4 END ASC")
    .bind(tenantId, since, until).all();
  return { period: { since, until }, groups: (result.results || []).map(row => ({
    status: row.status, retryBucket: row.retry_bucket, outboxCount: Number(row.outbox_count || 0),
    totalAttempts: Number(row.total_attempts || 0), firstCreatedAt: row.first_created_at, lastUpdatedAt: row.last_updated_at,
  })) };
}
export async function getMessageDeliveryActivityDaily(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const result = await db.prepare("SELECT strftime('%Y-%m-%d',o.updated_at,'unixepoch') AS day,o.status,COUNT(*) AS outbox_count,SUM(o.attempts) AS total_attempts,MAX(o.attempts) AS max_attempts FROM delivery_outbox o INNER JOIN messages m ON m.tenant_id=o.tenant_id AND m.id=o.message_id WHERE m.tenant_id=? AND o.updated_at>=? AND o.updated_at<? GROUP BY day,o.status ORDER BY day ASC,o.status ASC")
    .bind(tenantId, since, until).all();
  return { period: { since, until }, days: (result.results || []).map(row => ({
    day: row.day, status: row.status, outboxCount: Number(row.outbox_count || 0),
    totalAttempts: Number(row.total_attempts || 0), maxAttempts: Number(row.max_attempts || 0),
  })) };
}
export async function getMessageDeliveryAgeSummary(db, tenantId, { asOf } = {}) {
  validateAsOf(tenantId, asOf);
  const result = await db.prepare("SELECT o.status,CASE WHEN o.created_at>=? THEN '0-1h' WHEN o.created_at>=? THEN '1-24h' WHEN o.created_at>=? THEN '1-7d' ELSE '7d+' END AS age_bucket,COUNT(*) AS outbox_count,MIN(o.created_at) AS first_created_at,MAX(o.created_at) AS last_created_at FROM delivery_outbox o INNER JOIN messages m ON m.tenant_id=o.tenant_id AND m.id=o.message_id WHERE m.tenant_id=? AND o.created_at<=? GROUP BY o.status,age_bucket ORDER BY o.status ASC,CASE age_bucket WHEN '0-1h' THEN 0 WHEN '1-24h' THEN 1 WHEN '1-7d' THEN 2 ELSE 3 END ASC")
    .bind(asOf - 3600, asOf - DAY, asOf - 7 * DAY, tenantId, asOf).all();
  return { asOf, groups: (result.results || []).map(row => ({
    status: row.status, ageBucket: row.age_bucket, outboxCount: Number(row.outbox_count || 0),
    firstCreatedAt: row.first_created_at, lastCreatedAt: row.last_created_at,
  })) };
}
