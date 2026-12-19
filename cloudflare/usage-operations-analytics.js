import { getUsageSummary } from "./usage-metering.js";

const MAX_COMPARISON_RANGE = 183 * 86400;
const MAX_ANALYTICS_RANGE = 366 * 86400;

function validateTenant(tenantId) {
  if (typeof tenantId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(tenantId)) throw new TypeError("tenantId is invalid");
}
function validateWindow(tenantId, { since, until } = {}, maxRange = MAX_ANALYTICS_RANGE) {
  validateTenant(tenantId);
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(until) || until <= since) throw new RangeError("usage analytics time range is invalid");
  if (until - since > maxRange) throw new RangeError("usage analytics range exceeds the configured maximum");
}

export async function getUsagePeriodComparison(db, tenantId, { since, until } = {}) {
  validateWindow(tenantId, { since, until }, MAX_COMPARISON_RANGE);
  const duration = until - since;
  const previousSince = since - duration;
  if (previousSince < 0) throw new RangeError("comparison window requires an equally sized prior period");
  const result = await db.prepare(
    "SELECT CASE WHEN occurred_at>=? THEN 'current' ELSE 'previous' END AS period,event_type,COUNT(*) AS event_count,COALESCE(SUM(units),0) AS units FROM usage_events WHERE tenant_id=? AND occurred_at>=? AND occurred_at<? GROUP BY period,event_type ORDER BY period ASC,event_type ASC"
  ).bind(since, tenantId, previousSince, until).all();
  const groups = new Map();
  for (const row of result.results || []) {
    const item = groups.get(row.event_type) || { eventType: row.event_type, previousEventCount: 0, currentEventCount: 0, previousUnits: 0, currentUnits: 0 };
    const count = Number(row.event_count || 0), units = Number(row.units || 0);
    if (!Number.isSafeInteger(count) || !Number.isSafeInteger(units)) throw new RangeError("usage aggregate exceeds safe integer range");
    if (row.period === "current") { item.currentEventCount = count; item.currentUnits = units; }
    else { item.previousEventCount = count; item.previousUnits = units; }
    groups.set(row.event_type, item);
  }
  const items = [...groups.values()].sort((a,b)=>a.eventType.localeCompare(b.eventType)).map(item=>{
    const unitChangeBps = item.previousUnits > 0 ? Math.round((item.currentUnits / item.previousUnits - 1) * 10000) : null;
    if (unitChangeBps !== null && !Number.isSafeInteger(unitChangeBps)) throw new RangeError("usage comparison percentage exceeds safe integer range");
    return {
      ...item,
      eventCountDelta: item.currentEventCount - item.previousEventCount,
      unitDelta: item.currentUnits - item.previousUnits,
      unitChangeBps,
    };
  });
  return { previousPeriod: { since: previousSince, until: since }, currentPeriod: { since, until }, groups: items };
}

export async function getUsageQuotaProjection(db, tenantId, now = Math.floor(Date.now() / 1000)) {
  validateTenant(tenantId);
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("timestamp is invalid");
  const summary = await getUsageSummary(db, tenantId, now);
  if (!summary) return null;
  const date = new Date(summary.periodStart * 1000);
  const periodEnd = Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) / 1000);
  const elapsedSeconds = Math.max(1, now - summary.periodStart);
  const periodSeconds = periodEnd - summary.periodStart;
  const projectedUnits = Math.round(summary.used * periodSeconds / elapsedSeconds);
  if (!Number.isSafeInteger(projectedUnits) || !Number.isSafeInteger(summary.used) || !Number.isSafeInteger(summary.limit)) throw new RangeError("usage projection exceeds safe integer range");
  const utilizationBps = summary.limit > 0 ? Math.round(summary.used / summary.limit * 10000) : null;
  if (utilizationBps !== null && !Number.isSafeInteger(utilizationBps)) throw new RangeError("usage utilization exceeds safe integer range");
  return {
    tenantId,
    plan: summary.plan,
    periodStart: summary.periodStart,
    periodEnd,
    used: summary.used,
    limit: summary.limit,
    remaining: summary.remaining,
    utilizationBps,
    projectedUnits,
    projectedOverLimitUnits: Math.max(0, projectedUnits - summary.limit),
    forecastExceedsLimit: projectedUnits > summary.limit,
  };
}

export async function getUsagePeakDays(db, tenantId, { since, until, limit = 5 } = {}) {
  validateWindow(tenantId, { since, until });
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) throw new RangeError("limit must be between 1 and 10");
  const result = await db.prepare(
    "SELECT strftime('%Y-%m-%d',occurred_at,'unixepoch') AS day,COUNT(*) AS event_count,COALESCE(SUM(units),0) AS units FROM usage_events WHERE tenant_id=? AND occurred_at>=? AND occurred_at<? GROUP BY day ORDER BY units DESC,event_count DESC,day ASC LIMIT ?"
  ).bind(tenantId, since, until, limit).all();
  return {
    period: { since, until },
    days: (result.results || []).map(row => ({ day: row.day, eventCount: Number(row.event_count || 0), units: Number(row.units || 0) })),
  };
}
