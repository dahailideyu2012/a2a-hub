const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DAY = 86400;
const MAX_RANGE = 366 * DAY;

function validateRange(tenantId, { since, until } = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId)) throw new TypeError("tenantId is invalid");
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(until) || until <= since) {
    throw new RangeError("message participation analytics range is invalid");
  }
  if (until - since > MAX_RANGE) throw new RangeError("message participation analytics range exceeds 366 days");
}

export async function getMessageSenderActivityDaily(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const result = await db.prepare("SELECT strftime('%Y-%m-%d',created_at,'unixepoch') AS day,status,COUNT(*) AS message_count,COUNT(DISTINCT sender_agent_id) AS sender_count FROM messages WHERE tenant_id=? AND created_at>=? AND created_at<? GROUP BY day,status ORDER BY day ASC,status ASC")
    .bind(tenantId, since, until).all();
  return { period: { since, until }, days: (result.results || []).map(row => ({
    day: row.day, status: row.status, messageCount: Number(row.message_count || 0),
    senderCount: Number(row.sender_count || 0),
  })) };
}

export async function getMessageConversationSizeBuckets(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const result = await db.prepare("SELECT CASE WHEN message_count=1 THEN '1' WHEN message_count BETWEEN 2 AND 5 THEN '2-5' WHEN message_count BETWEEN 6 AND 20 THEN '6-20' ELSE '21+' END AS size_bucket,COUNT(*) AS conversation_count,SUM(message_count) AS message_count FROM (SELECT conversation_id,COUNT(*) AS message_count FROM messages WHERE tenant_id=? AND created_at>=? AND created_at<? GROUP BY conversation_id) GROUP BY size_bucket ORDER BY CASE size_bucket WHEN '1' THEN 0 WHEN '2-5' THEN 1 WHEN '6-20' THEN 2 ELSE 3 END")
    .bind(tenantId, since, until).all();
  return { period: { since, until }, buckets: (result.results || []).map(row => ({
    sizeBucket: row.size_bucket, conversationCount: Number(row.conversation_count || 0),
    messageCount: Number(row.message_count || 0),
  })) };
}

export async function getMessageParticipantReachSummary(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const result = await db.prepare("SELECT COUNT(*) AS message_count,COUNT(DISTINCT conversation_id) AS conversation_count,COUNT(DISTINCT sender_agent_id) AS unique_senders,COUNT(DISTINCT recipient_agent_id) AS unique_directed_recipients,SUM(CASE WHEN recipient_agent_id IS NULL THEN 1 ELSE 0 END) AS broadcast_messages FROM messages WHERE tenant_id=? AND created_at>=? AND created_at<?")
    .bind(tenantId, since, until).first();
  return { period: { since, until }, summary: {
    messageCount: Number(result?.message_count || 0),
    conversationCount: Number(result?.conversation_count || 0),
    uniqueSenders: Number(result?.unique_senders || 0),
    uniqueDirectedRecipients: Number(result?.unique_directed_recipients || 0),
    broadcastMessages: Number(result?.broadcast_messages || 0),
  } };
}
