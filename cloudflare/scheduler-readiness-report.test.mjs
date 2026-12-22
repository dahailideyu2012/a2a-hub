import test from "node:test";
import assert from "node:assert/strict";
import { getAutomationSchedulerReadinessReport, LANES } from "./scheduler-readiness-report.js";

function fakeDb(rows = []) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      const call = { sql, args: [] };
      calls.push(call);
      const statement = {
        bind(...args) { call.args = args; return statement; },
        async all() { return { results: rows }; },
      };
      return statement;
    },
  };
}

test("readiness report returns all five lanes and aggregate-only healthy metrics", async () => {
  const db = fakeDb([
    { lane: "agent_interconnect", status: "ready", task_count: 3, due_ready_count: 2, oldest_ready_created_at: 950, expired_lease_count: 0 },
    { lane: "security_permissions", status: "completed", task_count: 4, due_ready_count: 0, oldest_ready_created_at: null, expired_lease_count: 0 },
    { lane: "billing_operations", status: "blocked", task_count: 2, due_ready_count: 0, oldest_ready_created_at: null, expired_lease_count: 0 },
    { lane: "platform_operations", status: "leased", task_count: 1, due_ready_count: 0, oldest_ready_created_at: null, expired_lease_count: 0 },
    { lane: "quality_infrastructure", status: "cancelled", task_count: 1, due_ready_count: 0, oldest_ready_created_at: null, expired_lease_count: 0 },
  ]);
  const report = await getAutomationSchedulerReadinessReport(db, { now: 1000, maxReadyAgeSeconds: 100 });
  assert.equal(report.status, "healthy");
  assert.deepEqual(report.reasons, []);
  assert.equal(report.lanes.length, 5);
  assert.deepEqual(report.lanes.map((lane) => lane.lane), [...LANES]);
  assert.equal(report.totals.ready, 3);
  assert.equal(report.totals.completed, 4);
  assert.equal(report.totals.dueReady, 2);
  assert.equal(report.lanes[0].oldestReadyAgeSeconds, 50);
  assert.deepEqual(db.calls[0].args, [1000, 1000, 1000]);
});

test("expired leases, failed tasks and aged ready work produce explicit degradation reasons", async () => {
  const db = fakeDb([
    { lane: "agent_interconnect", status: "ready", task_count: 2, due_ready_count: 2, oldest_ready_created_at: 100, expired_lease_count: 0 },
    { lane: "security_permissions", status: "leased", task_count: 1, due_ready_count: 0, oldest_ready_created_at: null, expired_lease_count: 1 },
    { lane: "billing_operations", status: "failed", task_count: 2, due_ready_count: 0, oldest_ready_created_at: null, expired_lease_count: 0 },
  ]);
  const report = await getAutomationSchedulerReadinessReport(db, { now: 1000, maxReadyAgeSeconds: 300 });
  assert.equal(report.status, "degraded");
  assert.deepEqual(report.reasons, ["expired_leases_present", "failed_tasks_present", "ready_queue_age_exceeded"]);
  assert.equal(report.totals.expiredLeases, 1);
  assert.equal(report.totals.oldestReadyAgeSeconds, 900);
});

test("empty scheduler reports healthy zero counts and all fixed lanes", async () => {
  const report = await getAutomationSchedulerReadinessReport(fakeDb(), { now: 0 });
  assert.equal(report.status, "healthy");
  assert.equal(report.lanes.length, 5);
  assert.equal(report.totals.ready, 0);
  assert.equal(report.totals.expiredLeases, 0);
  assert.equal(report.totals.oldestReadyAgeSeconds, 0);
});

test("invalid timestamps and thresholds are rejected before database access", async () => {
  for (const options of [
    { now: -1 }, { now: Number.MAX_SAFE_INTEGER + 1 }, { now: 1.5 },
    { maxReadyAgeSeconds: -1 }, { maxReadyAgeSeconds: 86401 }, { maxReadyAgeSeconds: 1.5 },
  ]) {
    const db = fakeDb();
    await assert.rejects(() => getAutomationSchedulerReadinessReport(db, { now: 100, ...options }));
    assert.equal(db.calls.length, 0);
  }
});

test("query is read-only and excludes sensitive task data", async () => {
  const db = fakeDb();
  await getAutomationSchedulerReadinessReport(db, { now: 100 });
  const sql = db.calls[0].sql;
  assert.match(sql, /^SELECT lane,status,COUNT\(\*\)/);
  assert.match(sql, /GROUP BY lane,status ORDER BY lane,status$/);
  assert.doesNotMatch(sql, /INSERT|UPDATE|DELETE|payload_json|description|lease_owner|lease_token|task_key/i);
  assert.equal(db.calls.length, 1);
});

test("unknown persisted lane or status values are ignored defensively", async () => {
  const db = fakeDb([
    { lane: "unexpected", status: "ready", task_count: 99, due_ready_count: 99 },
    { lane: "agent_interconnect", status: "unexpected", task_count: 88 },
  ]);
  const report = await getAutomationSchedulerReadinessReport(db, { now: 10 });
  assert.equal(report.totals.ready, 0);
  assert.equal(report.lanes.length, 5);
});
