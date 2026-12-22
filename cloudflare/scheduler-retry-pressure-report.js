const LANES = Object.freeze(["agent_interconnect", "security_permissions", "billing_operations", "platform_operations", "quality_infrastructure"]);
const OUTCOMES = Object.freeze(["completed", "retry_scheduled", "terminal_failure", "lease_expired"]);
const MAX_WINDOW_SECONDS = 604800;
function validate(now, windowSeconds) {
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError("now is invalid");
  if (!Number.isInteger(windowSeconds) || windowSeconds < 60 || windowSeconds > MAX_WINDOW_SECONDS) throw new RangeError("windowSeconds is invalid");
}
function count(value) { const n = Number(value ?? 0); return Number.isSafeInteger(n) && n >= 0 ? n : 0; }
function timestamp(value) { if (value == null) return null; const n = Number(value); return Number.isSafeInteger(n) && n >= 0 ? n : null; }
/** Read-only, bounded-window aggregate of scheduler attempt outcomes. */
export async function getAutomationRetryPressureReport(db, { now = Math.floor(Date.now()/1000), windowSeconds = 3600 } = {}) {
  validate(now, windowSeconds);
  const windowStart = now - windowSeconds;
  const result = await db.prepare("SELECT lane,outcome,COUNT(*) AS attempt_count,MIN(finished_at) AS first_finished_at,MAX(finished_at) AS last_finished_at FROM automation_task_attempts WHERE finished_at>=? AND finished_at<=? GROUP BY lane,outcome ORDER BY lane,outcome").bind(windowStart, now).all();
  const lanes = new Map(LANES.map(lane => [lane, { lane, outcomes: Object.fromEntries(OUTCOMES.map(x => [x,0])), totalAttempts:0, retryAttempts:0, firstAttemptAt:null, lastAttemptAt:null }]));
  for (const row of result.results || []) {
    const item = lanes.get(row.lane); if (!item || !OUTCOMES.includes(row.outcome)) continue;
    const n = count(row.attempt_count); item.outcomes[row.outcome] = n; item.totalAttempts += n;
    if (row.outcome === "retry_scheduled" || row.outcome === "lease_expired") item.retryAttempts += n;
    const first = timestamp(row.first_finished_at), last = timestamp(row.last_finished_at);
    if (first !== null && (item.firstAttemptAt === null || first < item.firstAttemptAt)) item.firstAttemptAt = first;
    if (last !== null && (item.lastAttemptAt === null || last > item.lastAttemptAt)) item.lastAttemptAt = last;
  }
  const reports = [...lanes.values()];
  return { generatedAt:now, windowStart, windowSeconds,
    totals:{ attempts:reports.reduce((s,x)=>s+x.totalAttempts,0), retries:reports.reduce((s,x)=>s+x.retryAttempts,0),
      terminalFailures:reports.reduce((s,x)=>s+x.outcomes.terminal_failure,0),
      leaseExpirations:reports.reduce((s,x)=>s+x.outcomes.lease_expired,0) }, lanes:reports };
}
export { LANES, OUTCOMES, MAX_WINDOW_SECONDS };
