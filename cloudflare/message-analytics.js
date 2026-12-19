const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DAY = 86400;

function validateRange(tenantId, { since, until } = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId)) throw new TypeError("tenantId is invalid");
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(until) || until <= since) throw new RangeError("message analytics time range is invalid");
  if (until - since > 366 * DAY) throw new RangeError("message analytics range exceeds 366 days");
}

export async function getMessageStatusSummary(db, tenantId) {
  if (typeof tenantId !== "string" || !ID.test(tenantId)) throw new TypeError("tenantId is invalid");
  const result = await db.prepare("SELECT status,COUNT(*) AS message_count,MIN(created_at) AS first_created_at,MAX(created_at) AS last_created_at FROM messages WHERE tenant_id=? GROUP BY status ORDER BY status ASC")
    .bind(tenantId).all();
  return { groups: (result.results || []).map(row => ({
    status: row.status, messageCount: Number(row.message_count || 0),
    firstCreatedAt: row.first_created_at, lastCreatedAt: row.last_created_at,
  })) };
}

export async function getMessageCreatedDaily(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const result = await db.prepare("SELECT strftime('%Y-%m-%d',created_at,'unixepoch') AS day,status,COUNT(*) AS message_count FROM messages WHERE tenant_id=? AND created_at>=? AND created_at<? GROUP BY day,status ORDER BY day ASC,status ASC")
    .bind(tenantId, since, until).all();
  return { period: { since, until }, days: (result.results || []).map(row => ({
    day: row.day, status: row.status, messageCount: Number(row.message_count || 0),
  })) };
}

export async function getMessageDeliveryHealth(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const result = await db.prepare("SELECT o.status,COUNT(*) AS outbox_count,SUM(o.attempts) AS total_attempts,MAX(o.attempts) AS max_attempts,MIN(o.created_at) AS first_created_at,MAX(o.updated_at) AS last_updated_at FROM delivery_outbox o INNER JOIN messages m ON m.tenant_id=o.tenant_id AND m.id=o.message_id WHERE m.tenant_id=? AND o.created_at>=? AND o.created_at<? GROUP BY o.status ORDER BY o.status ASC")
    .bind(tenantId, since, until).all();
  return { period: { since, until }, groups: (result.results || []).map(row => ({
    status: row.status, outboxCount: Number(row.outbox_count || 0),
    totalAttempts: Number(row.total_attempts || 0), maxAttempts: Number(row.max_attempts || 0),
    firstCreatedAt: row.first_created_at, lastUpdatedAt: row.last_updated_at,
  })) };
}


export async function getMessageDeliveryAttemptsDaily(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const result = await db.prepare("SELECT strftime('%Y-%m-%d',o.created_at,'unixepoch') AS day,o.status,COUNT(*) AS outbox_count,SUM(COALESCE(o.attempts,0)) AS total_attempts,MAX(COALESCE(o.attempts,0)) AS max_attempts FROM delivery_outbox o INNER JOIN messages m ON m.tenant_id=o.tenant_id AND m.id=o.message_id WHERE m.tenant_id=? AND o.created_at>=? AND o.created_at<? GROUP BY day,o.status ORDER BY day ASC,o.status ASC")
    .bind(tenantId, since, until).all();
  return { period: { since, until }, days: (result.results || []).map(row => ({
    day: row.day, status: row.status, outboxCount: Number(row.outbox_count || 0),
    totalAttempts: Number(row.total_attempts || 0), maxAttempts: Number(row.max_attempts || 0),
  })) };
}

export async function getMessageDeliveryRetrySummary(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const result = await db.prepare("SELECT o.status,CASE WHEN COALESCE(o.attempts,0)=0 THEN '0' WHEN o.attempts=1 THEN '1' WHEN o.attempts BETWEEN 2 AND 3 THEN '2-3' ELSE '4+' END AS attempt_bucket,CASE WHEN COALESCE(o.attempts,0)=0 THEN 0 WHEN o.attempts=1 THEN 1 WHEN o.attempts BETWEEN 2 AND 3 THEN 2 ELSE 3 END AS bucket_order,COUNT(*) AS outbox_count FROM delivery_outbox o INNER JOIN messages m ON m.tenant_id=o.tenant_id AND m.id=o.message_id WHERE m.tenant_id=? AND o.created_at>=? AND o.created_at<? GROUP BY o.status,attempt_bucket,bucket_order ORDER BY o.status ASC,bucket_order ASC")
    .bind(tenantId, since, until).all();
  return { period: { since, until }, groups: (result.results || []).map(row => ({
    status: row.status, attemptBucket: row.attempt_bucket, outboxCount: Number(row.outbox_count || 0),
  })) };
}

export async function getMessageDeliveryAgeSummary(db, tenantId, { asOf } = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId)) throw new TypeError("tenantId is invalid");
  if (!Number.isSafeInteger(asOf) || asOf < 0) throw new RangeError("message delivery asOf is invalid");
  const since = Math.max(0, asOf - 366 * DAY);
  const result = await db.prepare("SELECT o.status,CASE WHEN (? - o.created_at)<3600 THEN '0-1h' WHEN (? - o.created_at)<86400 THEN '1-24h' WHEN (? - o.created_at)<604800 THEN '1-7d' ELSE '7d+' END AS age_bucket,CASE WHEN (? - o.created_at)<3600 THEN 0 WHEN (? - o.created_at)<86400 THEN 1 WHEN (? - o.created_at)<604800 THEN 2 ELSE 3 END AS bucket_order,COUNT(*) AS outbox_count,MIN(o.created_at) AS oldest_created_at,MAX(o.created_at) AS newest_created_at FROM delivery_outbox o INNER JOIN messages m ON m.tenant_id=o.tenant_id AND m.id=o.message_id WHERE m.tenant_id=? AND o.created_at>=? AND o.created_at<=? GROUP BY o.status,age_bucket,bucket_order ORDER BY o.status ASC,bucket_order ASC")
    .bind(asOf, asOf, asOf, asOf, asOf, asOf, tenantId, since, asOf).all();
  return { asOf, lookbackSeconds: 366 * DAY, groups: (result.results || []).map(row => ({
    status: row.status, ageBucket: row.age_bucket, outboxCount: Number(row.outbox_count || 0),
    oldestCreatedAt: row.oldest_created_at, newestCreatedAt: row.newest_created_at,
  })) };
}
