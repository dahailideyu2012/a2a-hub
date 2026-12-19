import test from "node:test";
import assert from "node:assert/strict";
import { getUsagePeriodComparison, getUsagePeakDays } from "./usage-operations-analytics.js";

function dbMock(rows = []) {
  const calls = [];
  return { calls, prepare(sql) { return { bind(...args) { return { sql, args, async all() { calls.push({ sql, args }); return { results: rows }; } }; } }; } };
}

test("usage period comparison uses equal adjacent windows and tenant-fenced grouping", async () => {
  const db = dbMock([
    { period: "previous", event_type: "task.completed", event_count: 2, units: 5 },
    { period: "current", event_type: "task.completed", event_count: 3, units: 9 },
  ]);
  const result = await getUsagePeriodComparison(db, "tenant-1", { since: 200, until: 300 });
  assert.deepEqual(db.calls[0].args, [200, "tenant-1", 100, 300]);
  assert.deepEqual(result.groups[0], { eventType: "task.completed", previousEventCount: 2, currentEventCount: 3, previousUnits: 5, currentUnits: 9, eventCountDelta: 1, unitDelta: 4, unitChangeBps: 8000 });
  assert.match(db.calls[0].sql, /WHERE tenant_id=\?/);
  assert.match(db.calls[0].sql, /GROUP BY period,event_type/);
});

test("usage peak days are stable, bounded and tenant-scoped", async () => {
  const db = dbMock([{ day: "2026-12-18", event_count: 5, units: 19 }]);
  const result = await getUsagePeakDays(db, "tenant-1", { since: 100, until: 200, limit: 3 });
  assert.deepEqual(result.days, [{ day: "2026-12-18", eventCount: 5, units: 19 }]);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 200, 3]);
  assert.match(db.calls[0].sql, /ORDER BY units DESC,event_count DESC,day ASC LIMIT \?/);
});

test("usage analytics reject invalid ranges, comparison windows and limits before DB access", async () => {
  const db = dbMock();
  await assert.rejects(() => getUsagePeriodComparison(db, "tenant-1", { since: 10, until: 10 }), /time range/);
  await assert.rejects(() => getUsagePeriodComparison(db, "tenant-1", { since: 100, until: 300 }), /prior period/);
  await assert.rejects(() => getUsagePeakDays(db, "tenant-1", { since: 0, until: 367 * 86400 }), /maximum/);
  await assert.rejects(() => getUsagePeakDays(db, "tenant-1", { since: 0, until: 100, limit: 11 }), /limit/);
  assert.equal(db.calls.length, 0);
});

test("usage quota projection uses current plan allowance and UTC month boundary", async () => {
  const now = Math.floor(Date.UTC(2026, 11, 15, 12, 0, 0) / 1000);
  const db = { calls: [], prepare(sql) { return { bind(...args) { return { sql, args, async first() { db.calls.push({ sql, args }); return { plan_code: "pro", included_units: 1000, used: 500 }; } }; } }; } };
  const { getUsageQuotaProjection } = await import("./usage-operations-analytics.js");
  const result = await getUsageQuotaProjection(db, "tenant-1", now);
  assert.equal(result.periodStart, Math.floor(Date.UTC(2026, 11, 1) / 1000));
  assert.equal(result.periodEnd, Math.floor(Date.UTC(2027, 0, 1) / 1000));
  assert.equal(result.used, 500);
  assert.equal(result.limit, 1000);
  assert.equal(result.utilizationBps, 5000);
  assert.ok(result.projectedUnits > result.used);
  assert.equal(result.forecastExceedsLimit, result.projectedUnits > result.limit);
  assert.equal(db.calls[0].args[1], "tenant-1");
});
