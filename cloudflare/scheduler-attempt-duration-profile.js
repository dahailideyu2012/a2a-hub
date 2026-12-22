const LANES = ["agent_interconnect", "security_permissions", "billing_operations", "platform_operations", "quality_infrastructure"];
const OUTCOMES = ["completed", "retry_scheduled", "terminal_failure", "lease_expired"];
function integer(value, name, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(name + " is invalid");
}
export async function getSchedulerAttemptDurationProfile(db, { now = Math.floor(Date.now() / 1000), lane = null, outcome = null, limit = 25 } = {}) {
  integer(now, "now", 0, Number.MAX_SAFE_INTEGER);
  if (lane !== null && !LANES.includes(lane)) throw new TypeError("lane is invalid");
  if (outcome !== null && !OUTCOMES.includes(outcome)) throw new TypeError("outcome is invalid");
  integer(limit, "limit", 1, 25);
  const windowStart = Math.max(0, now - 7 * 86400);
  const result = await db.prepare("SELECT lane,outcome,CASE WHEN finished_at-started_at<60 THEN 'under_1m' WHEN finished_at-started_at<300 THEN '1m_to_5m' WHEN finished_at-started_at<1800 THEN '5m_to_30m' ELSE '30m_or_more' END AS duration_band,COUNT(*) AS attempt_count,AVG(finished_at-started_at) AS average_duration_seconds,MAX(finished_at-started_at) AS max_duration_seconds FROM automation_task_attempts WHERE finished_at>=? AND finished_at<? AND (? IS NULL OR lane=?) AND (? IS NULL OR outcome=?) GROUP BY lane,outcome,duration_band ORDER BY lane,outcome,CASE duration_band WHEN 'under_1m' THEN 1 WHEN '1m_to_5m' THEN 2 WHEN '5m_to_30m' THEN 3 ELSE 4 END LIMIT ?").bind(windowStart, now, lane, lane, outcome, outcome, limit).all();
  const items = (result.results || []).map(row => ({
    lane: row.lane, outcome: row.outcome, durationBand: row.duration_band,
    attemptCount: Number(row.attempt_count || 0),
    averageDurationSeconds: Number(row.average_duration_seconds || 0),
    maxDurationSeconds: Number(row.max_duration_seconds || 0),
  }));
  return { windowStart, asOf: now, totalAttempts: items.reduce((sum, item) => sum + item.attemptCount, 0), items };
}
