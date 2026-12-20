const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DAY = 86400;
const MAX_RANGE = 366 * DAY;

function validateRange(tenantId, { since, until } = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId)) throw new TypeError("tenantId is invalid");
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(until) || until <= since) {
    throw new RangeError("message distribution analytics range is invalid");
  }
  if (until - since > MAX_RANGE) throw new RangeError("message distribution analytics range exceeds 366 days");
}

const BUCKET = "CASE WHEN message_count=1 THEN '1' WHEN message_count BETWEEN 2 AND 5 THEN '2-5' WHEN message_count BETWEEN 6 AND 20 THEN '6-20' ELSE '21+' END";
const BUCKET_ORDER = "CASE size_bucket WHEN '1' THEN 0 WHEN '2-5' THEN 1 WHEN '6-20' THEN 2 ELSE 3 END";

export async function getMessageHourlyVolume(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const result = await db.prepare("SELECT strftime('%Y-%m-%dT%H:00:00Z',created_at,'unixepoch') AS hour,status,COUNT(*) AS message_count,COUNT(DISTINCT conversation_id) AS conversation_count FROM messages WHERE tenant_id=? AND created_at>=? AND created_at<? GROUP BY hour,status ORDER BY hour ASC,status ASC")
    .bind(tenantId, since, until).all();
  return { period: { since, until }, hours: (result.results || []).map(row => ({
    hour: row.hour, status: row.status, messageCount: Number(row.message_count || 0),
    conversationCount: Number(row.conversation_count || 0),
  })) };
}

export async function getMessageSenderLoadBuckets(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const sql = `SELECT ${BUCKET} AS size_bucket,COUNT(*) AS sender_count,SUM(message_count) AS message_count FROM (SELECT sender_agent_id,COUNT(*) AS message_count FROM messages WHERE tenant_id=? AND sender_agent_id IS NOT NULL AND created_at>=? AND created_at<? GROUP BY sender_agent_id) GROUP BY size_bucket ORDER BY ${BUCKET_ORDER}`;
  const result = await db.prepare(sql).bind(tenantId, since, until).all();
  return { period: { since, until }, buckets: (result.results || []).map(row => ({
    sizeBucket: row.size_bucket, senderCount: Number(row.sender_count || 0),
    messageCount: Number(row.message_count || 0),
  })) };
}

export async function getMessageRecipientLoadBuckets(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const sql = `SELECT ${BUCKET} AS size_bucket,COUNT(*) AS recipient_count,SUM(message_count) AS message_count FROM (SELECT recipient_agent_id,COUNT(*) AS message_count FROM messages WHERE tenant_id=? AND recipient_agent_id IS NOT NULL AND created_at>=? AND created_at<? GROUP BY recipient_agent_id) GROUP BY size_bucket ORDER BY ${BUCKET_ORDER}`;
  const result = await db.prepare(sql).bind(tenantId, since, until).all();
  return { period: { since, until }, buckets: (result.results || []).map(row => ({
    sizeBucket: row.size_bucket, recipientCount: Number(row.recipient_count || 0),
    messageCount: Number(row.message_count || 0),
  })) };
}
