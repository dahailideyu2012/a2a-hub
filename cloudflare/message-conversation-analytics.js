const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DAY = 86400;
const MAX_RANGE = 366 * DAY;

function validateRange(tenantId, { since, until } = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId)) throw new TypeError("tenantId is invalid");
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(until) || until <= since) {
    throw new RangeError("message conversation analytics range is invalid");
  }
  if (until - since > MAX_RANGE) throw new RangeError("message conversation analytics range exceeds 366 days");
}

export async function getMessageConversationVolumeDaily(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const result = await db.prepare("SELECT strftime('%Y-%m-%d',created_at,'unixepoch') AS day,status,COUNT(*) AS message_count,COUNT(DISTINCT conversation_id) AS conversation_count FROM messages WHERE tenant_id=? AND created_at>=? AND created_at<? GROUP BY day,status ORDER BY day ASC,status ASC")
    .bind(tenantId, since, until).all();
  return { period: { since, until }, days: (result.results || []).map(row => ({
    day: row.day, status: row.status, messageCount: Number(row.message_count || 0),
    conversationCount: Number(row.conversation_count || 0),
  })) };
}

export async function getMessageRecipientCoverageSummary(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const result = await db.prepare("SELECT status,CASE WHEN recipient_agent_id IS NULL THEN 'broadcast' ELSE 'directed' END AS recipient_mode,COUNT(*) AS message_count,COUNT(DISTINCT conversation_id) AS conversation_count FROM messages WHERE tenant_id=? AND created_at>=? AND created_at<? GROUP BY status,recipient_mode ORDER BY status ASC,CASE recipient_mode WHEN 'directed' THEN 0 ELSE 1 END ASC")
    .bind(tenantId, since, until).all();
  return { period: { since, until }, groups: (result.results || []).map(row => ({
    status: row.status, recipientMode: row.recipient_mode, messageCount: Number(row.message_count || 0),
    conversationCount: Number(row.conversation_count || 0),
  })) };
}

export async function getMessageRecordUpdateLatencyDaily(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const result = await db.prepare("SELECT strftime('%Y-%m-%d',updated_at,'unixepoch') AS day,status,COUNT(*) AS message_count,AVG(updated_at-created_at) AS average_seconds,MIN(updated_at-created_at) AS minimum_seconds,MAX(updated_at-created_at) AS maximum_seconds FROM messages WHERE tenant_id=? AND updated_at>=? AND updated_at<? AND updated_at>=created_at GROUP BY day,status ORDER BY day ASC,status ASC")
    .bind(tenantId, since, until).all();
  return { period: { since, until }, days: (result.results || []).map(row => ({
    day: row.day, status: row.status, messageCount: Number(row.message_count || 0),
    averageSeconds: row.average_seconds == null ? null : Number(row.average_seconds),
    minimumSeconds: row.minimum_seconds == null ? null : Number(row.minimum_seconds),
    maximumSeconds: row.maximum_seconds == null ? null : Number(row.maximum_seconds),
  })) };
}
