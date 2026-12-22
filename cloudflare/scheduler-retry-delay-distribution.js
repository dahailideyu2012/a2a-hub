const LANES = ["agent_interconnect", "security_permissions", "billing_operations", "platform_operations", "quality_infrastructure"];
function integer(value, name, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(name + " is invalid");
}
export async function getSchedulerRetryDelayDistribution(db, { now = Math.floor(Date.now() / 1000), lane = null, limit = 25 } = {}) {
  integer(now, "now", 0, Number.MAX_SAFE_INTEGER);
  if (lane !== null && !LANES.includes(lane)) throw new TypeError("lane is invalid");
  integer(limit, "limit", 1, 25);
  const windowStart = Math.max(0, now - 30 * 86400);
  const result = await db.prepare("SELECT lane,CASE WHEN retry_at-finished_at<60 THEN 'under_1m' WHEN retry_at-finished_at<300 THEN '1m_to_5m' WHEN retry_at-finished_at<1800 THEN '5m_to_30m' ELSE '30m_or_more' END AS delay_band,COUNT(*) AS retry_count,AVG(retry_at-finished_at) AS average_delay_seconds,MAX(retry_at-finished_at) AS max_delay_seconds FROM automation_task_attempts WHERE outcome='retry_scheduled' AND retry_at IS NOT NULL AND retry_at>=finished_at AND finished_at>=? AND finished_at<? AND (? IS NULL OR lane=?) GROUP BY lane,delay_band ORDER BY lane,CASE delay_band WHEN 'under_1m' THEN 1 WHEN '1m_to_5m' THEN 2 WHEN '5m_to_30m' THEN 3 ELSE 4 END LIMIT ?").bind(windowStart, now, lane, lane, limit).all();
  const items = (result.results || []).map(row => ({
    lane: row.lane, delayBand: row.delay_band, retryCount: Number(row.retry_count || 0),
    averageDelaySeconds: Number(row.average_delay_seconds || 0), maxDelaySeconds: Number(row.max_delay_seconds || 0),
  }));
  return { windowStart, asOf: now, totalRetries: items.reduce((sum, item) => sum + item.retryCount, 0), items };
}
