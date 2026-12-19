import test from "node:test";
import assert from "node:assert/strict";
import { getTaskOutboxDispatchLatencyDaily, getTaskOutboxRetryBucketSummary, getTaskTerminalOutcomeDaily } from "./task-dispatch-analytics.js";
import { TOOL_DEFINITIONS } from "./mcp-server.js";
function dbMock(rows = []) { const calls = []; return { calls, prepare(sql) { return { bind(...args) { return { async all() { calls.push({ sql, args }); return { results: rows }; } }; } }; } }; }
test("dispatch latency daily uses UTC dispatch day and excludes invalid durations", async () => {
  const db = dbMock([{ day: "2026-12-20", status: "dispatched", dispatch_count: 2, average_seconds: 30, minimum_seconds: 10, maximum_seconds: 50 }]);
  const result = await getTaskOutboxDispatchLatencyDaily(db, "tenant-1", { since: 100, until: 200 });
  assert.equal(result.days[0].averageSeconds, 30);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 200]);
  assert.match(db.calls[0].sql, /strftime\('%Y-%m-%d',dispatched_at,'unixepoch'\)/);
  assert.match(db.calls[0].sql, /dispatched_at>=created_at/);
  assert.doesNotMatch(db.calls[0].sql, /payload_json|task_id/);
});
test("retry buckets are deterministic and aggregate-only", async () => {
  const db = dbMock([{ status: "dead", attempt_bucket: "2-3", outbox_count: 3, total_attempts: 7, first_created_at: 10, last_created_at: 20 }]);
  const result = await getTaskOutboxRetryBucketSummary(db, "tenant-1", { since: 10, until: 30 });
  assert.equal(result.groups[0].attemptBucket, "2-3");
  assert.equal(result.groups[0].totalAttempts, 7);
  assert.match(db.calls[0].sql, /COALESCE\(attempts,0\)/);
  assert.doesNotMatch(db.calls[0].sql, /payload_json|task_id/);
});
test("terminal outcomes group by UTC completion day and exclude negative durations", async () => {
  const db = dbMock([{ day: "2026-12-20", status: "failed", task_count: 1, average_seconds: 12, minimum_seconds: 12, maximum_seconds: 12 }]);
  const result = await getTaskTerminalOutcomeDaily(db, "tenant-1", { since: 100, until: 200 });
  assert.equal(result.days[0].status, "failed");
  assert.equal(result.days[0].taskCount, 1);
  assert.match(db.calls[0].sql, /status IN \('completed','failed','canceled'\)/);
  assert.match(db.calls[0].sql, /completed_at>=created_at/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 200]);
});
test("invalid tenant/range rejects before database access", async () => {
  const db = dbMock();
  await assert.rejects(() => getTaskOutboxDispatchLatencyDaily(db, "bad tenant", { since: 0, until: 1 }), /tenantId/);
  await assert.rejects(() => getTaskOutboxRetryBucketSummary(db, "tenant-1", { since: 5, until: 5 }), /range/);
  await assert.rejects(() => getTaskTerminalOutcomeDaily(db, "tenant-1", { since: 0, until: 367 * 86400 }), /366 days/);
  assert.equal(db.calls.length, 0);
});
test("three new task tools have strict schemas and unique names", () => {
  const names = ["tasks.outbox_dispatch_latency_daily", "tasks.outbox_retry_bucket_summary", "tasks.terminal_outcome_daily"];
  for (const name of names) {
    const tool = TOOL_DEFINITIONS.find(item => item.name === name);
    assert.ok(tool, name);
    assert.equal(tool.scope, "tasks:read");
    assert.equal(tool.inputSchema.additionalProperties, false);
  }
  assert.equal(new Set(TOOL_DEFINITIONS.map(item => item.name)).size, TOOL_DEFINITIONS.length);
});
