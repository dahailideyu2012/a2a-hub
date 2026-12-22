const LANES = ["agent_interconnect", "security_permissions", "billing_operations", "platform_operations", "quality_infrastructure"];
function integer(value, name, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(name + " is invalid");
}
export async function getSchedulerAttemptOutcomeRatio(db, { now = Math.floor(Date.now() / 1000), lane = null, limit = 5 } = {}) {
  integer(now, "now", 0, Number.MAX_SAFE_INTEGER);
  if (lane !== null && !LANES.includes(lane)) throw new TypeError("lane is invalid");
  integer(limit, "limit", 1, 5);
  const windowStart = Math.max(0, now - 30 * 86400);
  const result = await db.prepare("SELECT lane,COUNT(*) AS total_attempts,SUM(CASE WHEN outcome='completed' THEN 1 ELSE 0 END) AS completed_attempts,SUM(CASE WHEN outcome='retry_scheduled' THEN 1 ELSE 0 END) AS retry_scheduled_attempts,SUM(CASE WHEN outcome='terminal_failure' THEN 1 ELSE 0 END) AS terminal_failures,SUM(CASE WHEN outcome='lease_expired' THEN 1 ELSE 0 END) AS lease_expiries,ROUND(100.0*SUM(CASE WHEN outcome='completed' THEN 1 ELSE 0 END)/NULLIF(SUM(CASE WHEN outcome IN ('completed','terminal_failure','lease_expired') THEN 1 ELSE 0 END),0),2) AS settled_success_rate_percent,MAX(finished_at) AS latest_finished_at FROM automation_task_attempts WHERE finished_at>=? AND finished_at<? AND (? IS NULL OR lane=?) GROUP BY lane ORDER BY lane LIMIT ?").bind(windowStart, now, lane, lane, limit).all();
  const items = (result.results || []).map(row => ({
    lane: row.lane, totalAttempts: Number(row.total_attempts || 0),
    completedAttempts: Number(row.completed_attempts || 0),
    retryScheduledAttempts: Number(row.retry_scheduled_attempts || 0),
    terminalFailures: Number(row.terminal_failures || 0),
    leaseExpiries: Number(row.lease_expiries || 0),
    settledSuccessRatePercent: row.settled_success_rate_percent == null ? null : Number(row.settled_success_rate_percent),
    latestFinishedAt: row.latest_finished_at == null ? null : Number(row.latest_finished_at),
  }));
  return { windowStart, asOf: now, totalAttempts: items.reduce((sum, item) => sum + item.totalAttempts, 0), items };
}
