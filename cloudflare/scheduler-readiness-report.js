const LANES = Object.freeze([
  "agent_interconnect",
  "security_permissions",
  "billing_operations",
  "platform_operations",
  "quality_infrastructure",
]);
const STATUSES = Object.freeze(["blocked", "ready", "leased", "completed", "failed", "cancelled"]);
const MAX_READY_AGE_SECONDS = 86400;

function validateOptions({ now, maxReadyAgeSeconds }) {
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError("now is invalid");
  if (!Number.isInteger(maxReadyAgeSeconds) || maxReadyAgeSeconds < 0 || maxReadyAgeSeconds > MAX_READY_AGE_SECONDS) {
    throw new RangeError("maxReadyAgeSeconds is invalid");
  }
}

function count(value) {
  const parsed = Number(value ?? 0);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

/** Read a bounded aggregate-only health snapshot for the five scheduler lanes. */
export async function getAutomationSchedulerReadinessReport(db, {
  now = Math.floor(Date.now() / 1000),
  maxReadyAgeSeconds = 900,
} = {}) {
  validateOptions({ now, maxReadyAgeSeconds });
  const result = await db.prepare(
    "SELECT lane,status,COUNT(*) AS task_count," +
    "SUM(CASE WHEN status='ready' AND available_at<=? THEN 1 ELSE 0 END) AS due_ready_count," +
    "MIN(CASE WHEN status='ready' AND available_at<=? THEN created_at ELSE NULL END) AS oldest_ready_created_at," +
    "SUM(CASE WHEN status='leased' AND lease_expires_at<=? THEN 1 ELSE 0 END) AS expired_lease_count " +
    "FROM automation_tasks GROUP BY lane,status ORDER BY lane,status"
  ).bind(now, now, now).all();

  const lanes = new Map(LANES.map((lane) => [lane, {
    lane,
    counts: Object.fromEntries(STATUSES.map((status) => [status, 0])),
    dueReadyCount: 0,
    expiredLeaseCount: 0,
    oldestReadyCreatedAt: null,
  }]));

  for (const row of result.results || []) {
    const lane = lanes.get(row.lane);
    if (!lane || !STATUSES.includes(row.status)) continue;
    lane.counts[row.status] = count(row.task_count);
    if (row.status === "ready") {
      lane.dueReadyCount = count(row.due_ready_count);
      const createdAt = row.oldest_ready_created_at === null || row.oldest_ready_created_at === undefined
        ? null
        : Number(row.oldest_ready_created_at);
      if (Number.isSafeInteger(createdAt) && createdAt >= 0) lane.oldestReadyCreatedAt = createdAt;
    }
    if (row.status === "leased") lane.expiredLeaseCount = count(row.expired_lease_count);
  }

  const laneReports = [...lanes.values()].map((lane) => ({
    lane: lane.lane,
    counts: lane.counts,
    dueReadyCount: lane.dueReadyCount,
    expiredLeaseCount: lane.expiredLeaseCount,
    oldestReadyAgeSeconds: lane.oldestReadyCreatedAt === null
      ? null
      : Math.max(0, now - lane.oldestReadyCreatedAt),
  }));
  const totals = Object.fromEntries(STATUSES.map((status) => [
    status, laneReports.reduce((sum, lane) => sum + lane.counts[status], 0),
  ]));
  const dueReadyCount = laneReports.reduce((sum, lane) => sum + lane.dueReadyCount, 0);
  const expiredLeaseCount = laneReports.reduce((sum, lane) => sum + lane.expiredLeaseCount, 0);
  const oldestReadyAgeSeconds = laneReports.reduce(
    (oldest, lane) => lane.oldestReadyAgeSeconds === null ? oldest : Math.max(oldest, lane.oldestReadyAgeSeconds),
    0,
  );
  const reasons = [];
  if (expiredLeaseCount > 0) reasons.push("expired_leases_present");
  if (totals.failed > 0) reasons.push("failed_tasks_present");
  if (oldestReadyAgeSeconds > maxReadyAgeSeconds) reasons.push("ready_queue_age_exceeded");

  return {
    generatedAt: now,
    status: reasons.length === 0 ? "healthy" : "degraded",
    reasons,
    thresholds: { maxReadyAgeSeconds },
    totals: {
      ...totals,
      dueReady: dueReadyCount,
      expiredLeases: expiredLeaseCount,
      oldestReadyAgeSeconds,
    },
    lanes: laneReports,
  };
}

export { LANES, STATUSES, MAX_READY_AGE_SECONDS };
