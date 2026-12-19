const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DAY = 86400;
function validateRange(tenantId, { since, until } = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId)) throw new TypeError("tenantId is invalid");
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(until) || until <= since) throw new RangeError("task dispatch range is invalid");
  if (until - since > 366 * DAY) throw new RangeError("task dispatch range exceeds 366 days");
}
export async function getTaskOutboxDispatchLatencyDaily(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const result = await db.prepare("SELECT strftime('%Y-%m-%d',dispatched_at,'unixepoch') AS day,status,COUNT(*) AS dispatch_count,AVG(dispatched_at-created_at) AS average_seconds,MIN(dispatched_at-created_at) AS minimum_seconds,MAX(dispatched_at-created_at) AS maximum_seconds FROM task_outbox WHERE tenant_id=? AND dispatched_at IS NOT NULL AND dispatched_at>=created_at AND dispatched_at>=? AND dispatched_at<? GROUP BY day,status ORDER BY day ASC,status ASC").bind(tenantId, since, until).all();
  return { period: { since, until }, days: (result.results || []).map(row => ({ day: row.day, status: row.status, dispatchCount: Number(row.dispatch_count || 0), averageSeconds: row.average_seconds == null ? null : Number(row.average_seconds), minimumSeconds: row.minimum_seconds == null ? null : Number(row.minimum_seconds), maximumSeconds: row.maximum_seconds == null ? null : Number(row.maximum_seconds) })) };
}
export async function getTaskOutboxRetryBucketSummary(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const result = await db.prepare("SELECT status,CASE WHEN COALESCE(attempts,0)=0 THEN '0' WHEN attempts=1 THEN '1' WHEN attempts BETWEEN 2 AND 3 THEN '2-3' ELSE '4+' END AS attempt_bucket,COUNT(*) AS outbox_count,SUM(COALESCE(attempts,0)) AS total_attempts,MIN(created_at) AS first_created_at,MAX(created_at) AS last_created_at FROM task_outbox WHERE tenant_id=? AND created_at>=? AND created_at<? GROUP BY status,attempt_bucket ORDER BY status ASC,CASE attempt_bucket WHEN '0' THEN 0 WHEN '1' THEN 1 WHEN '2-3' THEN 2 ELSE 3 END ASC").bind(tenantId, since, until).all();
  return { period: { since, until }, groups: (result.results || []).map(row => ({ status: row.status, attemptBucket: row.attempt_bucket, outboxCount: Number(row.outbox_count || 0), totalAttempts: Number(row.total_attempts || 0), firstCreatedAt: row.first_created_at, lastCreatedAt: row.last_created_at })) };
}
export async function getTaskTerminalOutcomeDaily(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const result = await db.prepare("SELECT strftime('%Y-%m-%d',completed_at,'unixepoch') AS day,status,COUNT(*) AS task_count,AVG(completed_at-created_at) AS average_seconds,MIN(completed_at-created_at) AS minimum_seconds,MAX(completed_at-created_at) AS maximum_seconds FROM a2a_tasks WHERE tenant_id=? AND status IN ('completed','failed','canceled') AND completed_at IS NOT NULL AND completed_at>=created_at AND completed_at>=? AND completed_at<? GROUP BY day,status ORDER BY day ASC,status ASC").bind(tenantId, since, until).all();
  return { period: { since, until }, days: (result.results || []).map(row => ({ day: row.day, status: row.status, taskCount: Number(row.task_count || 0), averageSeconds: row.average_seconds == null ? null : Number(row.average_seconds), minimumSeconds: row.minimum_seconds == null ? null : Number(row.minimum_seconds), maximumSeconds: row.maximum_seconds == null ? null : Number(row.maximum_seconds) })) };
}
