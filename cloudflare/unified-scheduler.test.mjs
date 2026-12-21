import test from "node:test";
import assert from "node:assert/strict";
import {
  createAutomationTask, refreshBlockedAutomationTasks, cancelPendingAutomationTask, failBlockedAutomationTasksWithTerminalDependencies, recoverExpiredAutomationLeases,
  claimReadyAutomationTasks, renewAutomationTaskLease, completeAutomationTask, failAutomationTask,
  getAutomationSchedulerSummary, getAutomationSchedulerHealth, tickAutomationScheduler, setAutomationLanePaused, getAutomationLaneControls,
} from "./unified-scheduler.js";

function fakeDb({ all: allRows = [], first: firstRow = null, changes = 1 } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      const call = { sql, args: [] };
      calls.push(call);
      const statement = {
        async all() { return { results: allRows }; },
        async first() { return firstRow; },
        async run() { return { meta: { changes } }; },
        bind(...args) { call.args = args; return statement; },
      };
      return statement;
    },
  };
}

test("task creation validates lane, identity, payload, dependencies and creates ready work", async () => {
  const db = fakeDb();
  const result = await createAutomationTask(db, {
    taskKey: "A2A-AGENT-001", lane: "agent_interconnect", title: "Implement discovery",
  }, { now: 100, id: "task-001" });
  assert.deepEqual(result, { created: true, taskKey: "A2A-AGENT-001", status: "ready" });
  assert.match(db.calls[1].sql, /INSERT INTO automation_tasks/);
  assert.deepEqual(db.calls[1].args.slice(0, 8), [
    "task-001", "A2A-AGENT-001", "agent_interconnect", "Implement discovery", "", "ready", 50, "[]",
  ]);
});

test("duplicate task keys return the persisted state without overwriting the task", async () => {
  const db = fakeDb({ first: { status: "completed" } });
  const result = await createAutomationTask(db, {
    taskKey: "A2A-AGENT-001", lane: "agent_interconnect", title: "Changed title",
  }, { now: 200, id: "task-duplicate" });
  assert.deepEqual(result, { created: false, taskKey: "A2A-AGENT-001", status: "completed" });
  assert.equal(db.calls.length, 1);
  assert.match(db.calls[0].sql, /SELECT status FROM automation_tasks WHERE task_key=\?/);
});

test("dependent task remains blocked and unknown dependencies are rejected", async () => {
  const db = fakeDb({ all: [{ task_key: "BASE-001" }] });
  const result = await createAutomationTask(db, {
    taskKey: "SEC-002", lane: "security_permissions", title: "Add audit gate", dependencies: ["BASE-001"],
  }, { now: 100, id: "task-002" });
  assert.equal(result.status, "blocked");
  assert.match(db.calls[1].sql, /json_each/);
  const missing = fakeDb();
  await assert.rejects(() => createAutomationTask(missing, {
    taskKey: "SEC-003", lane: "security_permissions", title: "Missing dep", dependencies: ["NOPE"],
  }, { now: 100, id: "task-003" }), /unknown_task_dependencies/);
  assert.equal(missing.calls.length, 2);
});

test("task input rejects unknown lanes, duplicate dependencies and oversized payloads", async () => {
  const db = fakeDb();
  await assert.rejects(() => createAutomationTask(db, {
    taskKey: "X-1", lane: "production_deploy", title: "Forbidden lane",
  }), /lane/);
  await assert.rejects(() => createAutomationTask(db, {
    taskKey: "X-2", lane: "quality_infrastructure", title: "Duplicate", dependencies: ["D-1", "D-1"],
  }), /unique/);
  await assert.rejects(() => createAutomationTask(db, {
    taskKey: "X-3", lane: "quality_infrastructure", title: "Huge", payload: { blob: "x".repeat(17000) },
  }), /too large/);
  assert.equal(db.calls.length, 0);
});

test("dependency refresh promotes only tasks whose dependencies all completed", async () => {
  const db = fakeDb({ changes: 2 });
  assert.equal(await refreshBlockedAutomationTasks(db, 200, 25), 2);
  assert.match(db.calls[0].sql, /dep.status!='completed'/);
  assert.deepEqual(db.calls[0].args, [200, 200, 25]);
});

test("pending task cancellation is atomic and never cancels leased or terminal work", async () => {
  const ready = fakeDb({ changes: 1 });
  assert.deepEqual(await cancelPendingAutomationTask(ready, "A-1", 250), { cancelled: true, status: "cancelled" });
  assert.match(ready.calls[0].sql, /status IN/);
  assert.deepEqual(ready.calls[0].args, [250, "A-1"]);
  const blocked = fakeDb({ changes: 1 });
  assert.deepEqual(await cancelPendingAutomationTask(blocked, "A-2", 250), { cancelled: true, status: "cancelled" });
  const leased = fakeDb({ changes: 0, first: { status: "leased" } });
  assert.deepEqual(await cancelPendingAutomationTask(leased, "A-3", 250), { cancelled: false, status: "leased" });
  assert.equal(leased.calls.length, 2);
  const terminal = fakeDb({ changes: 0, first: { status: "completed" } });
  assert.deepEqual(await cancelPendingAutomationTask(terminal, "A-4", 250), { cancelled: false, status: "completed" });
  const missing = fakeDb({ changes: 0 });
  assert.deepEqual(await cancelPendingAutomationTask(missing, "A-5", 250), { cancelled: false, status: "not_found" });
  const invalid = fakeDb();
  await assert.rejects(() => cancelPendingAutomationTask(invalid, "../unsafe", 250), /taskKey/);
  await assert.rejects(() => cancelPendingAutomationTask(invalid, "A-6", -1), /now/);
  assert.equal(invalid.calls.length, 0);
});

test("blocked tasks fail when any direct or transitive dependency is failed or cancelled", async () => {
  const db = fakeDb({ changes: 2 });
  assert.equal(await failBlockedAutomationTasksWithTerminalDependencies(db, 275, 25), 2);
  const sql = db.calls[0].sql;
  assert.match(sql, /WITH RECURSIVE dependency_chain/);
  assert.match(sql, /UNION SELECT chain\.root_id/);
  assert.match(sql, /dep\.status='blocked'/);
  assert.match(sql, /terminal\.status IN \('failed','cancelled'\)/);
  assert.match(sql, /last_error_code='dependency_terminal'/);
  assert.match(sql, /ORDER BY t\.priority DESC,t\.created_at,t\.id LIMIT \?/);
  assert.doesNotMatch(sql, /UNION ALL/);
  assert.deepEqual(db.calls[0].args, [275, 25]);

  const invalid = fakeDb();
  await assert.rejects(() => failBlockedAutomationTasksWithTerminalDependencies(invalid, -1), /now/);
  await assert.rejects(() => failBlockedAutomationTasksWithTerminalDependencies(invalid, 275, 0), /limit/);
  await assert.rejects(() => failBlockedAutomationTasksWithTerminalDependencies(invalid, 275, 501), /limit/);
  assert.equal(invalid.calls.length, 0);
});

test("expired leases are recovered and exhausted attempts become failed", async () => {
  const db = fakeDb({ changes: 3 });
  assert.equal(await recoverExpiredAutomationLeases(db, 300, 10), 3);
  assert.match(db.calls[0].sql, /attempt_count>=max_attempts THEN 'failed' ELSE 'ready'/);
  assert.match(db.calls[0].sql, /lease_expires_at<=\?/);
  assert.deepEqual(db.calls[0].args, [300, 300, 300, 10]);
});

test("claim uses atomic lease tokens, bounded batches and dependency fencing", async () => {
  const db = fakeDb({ all: [{
    id: "task-1", task_key: "A-1", lane: "agent_interconnect", title: "A",
    description: "", priority: 90, payload_json: "{\"scope\":\"read\"}",
    attempt_count: 1, max_attempts: 3, lease_token: "a".repeat(32), lease_expires_at: 420,
  }] });
  const rows = await claimReadyAutomationTasks(db, "runner-1", { now: 300, limit: 5, leaseSeconds: 120 });
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].payload, { scope: "read" });
  assert.equal(rows[0].leaseToken, "a".repeat(32));
  assert.match(db.calls[0].sql, /randomblob\(16\)/);
  assert.match(db.calls[0].sql, /NOT EXISTS/);
  assert.deepEqual(db.calls[0].args, ["runner-1", 420, 300, 300, null, null, 5]);
  await assert.rejects(() => claimReadyAutomationTasks(db, "runner-1", { now: 300, limit: 51 }), /limit/);
});

test("lease renewal is token-fenced, bounded, and never revives an expired lease", async () => {
  const db = fakeDb({ changes: 1 });
  assert.equal(await renewAutomationTaskLease(db, "A-1", "b".repeat(32), 300, 120), true);
  assert.match(db.calls[0].sql, /lease_expires_at=MAX\(lease_expires_at,\?\)/);
  assert.match(db.calls[0].sql, /status='leased' AND lease_token=\? AND lease_expires_at>\?/);
  assert.deepEqual(db.calls[0].args, [420, 300, "A-1", "b".repeat(32), 300]);
  const lost = fakeDb({ changes: 0 });
  assert.equal(await renewAutomationTaskLease(lost, "A-1", "c".repeat(32), 300, 120), false);
  const invalid = fakeDb();
  await assert.rejects(() => renewAutomationTaskLease(invalid, "A-1", "b".repeat(32), 300, 901), /leaseSeconds/);
  await assert.rejects(() => renewAutomationTaskLease(invalid, "A-1", "b".repeat(32), Number.MAX_SAFE_INTEGER, 120), /lease expiry/);
  assert.equal(invalid.calls.length, 0);
});

test("completion rejects expired leases and clears valid lease metadata", async () => {
  const db = fakeDb({ changes: 1 });
  assert.equal(await completeAutomationTask(db, "A-1", "b".repeat(32), 500), true);
  assert.match(db.calls[0].sql, /status='leased' AND lease_token=\? AND lease_expires_at>\?/);
  assert.match(db.calls[0].sql, /lease_owner=NULL,lease_token=NULL,lease_expires_at=NULL/);
  assert.deepEqual(db.calls[0].args, [500, 500, "A-1", "b".repeat(32), 500]);
  const expired = fakeDb({ changes: 0 });
  assert.equal(await completeAutomationTask(expired, "A-1", "b".repeat(32), 500), false);
});

test("failure is sanitized, retried with backoff, or terminal after max attempts", async () => {
  const db = fakeDb({ first: { status: "ready", attempt_count: 1 } });
  const result = await failAutomationTask(db, "A-1", "c".repeat(32), "runner_timeout", 600);
  assert.deepEqual(result, { updated: true, status: "ready", attempt: 1, retryAt: 4200 });
  assert.equal(db.calls[0].args[2], "runner_timeout");
  assert.match(db.calls[0].sql, /status='leased' AND lease_token=\? AND lease_expires_at>\?/);
  assert.equal(db.calls[0].args[5], 600);
  assert.match(db.calls[0].sql, /attempt_count>=max_attempts THEN 'failed'/);
  const lost = fakeDb();
  assert.deepEqual(await failAutomationTask(lost, "A-1", "d".repeat(32), "oops", 600), { updated: false, status: "lease_lost" });
  const expired = fakeDb();
  assert.deepEqual(await failAutomationTask(expired, "A-1", "d".repeat(32), "runner_timeout", 600), { updated: false, status: "lease_lost" });
  assert.match(expired.calls[0].sql, /lease_expires_at>\?/);
});

test("scheduler summary is aggregate-only and tick recovers leases before unblocking", async () => {
  const db = fakeDb({ changes: 1, all: [{ lane: "quality_infrastructure", status: "ready", task_count: 4 }] });
  assert.deepEqual(await getAutomationSchedulerSummary(db), [{ lane: "quality_infrastructure", status: "ready", count: 4 }]);
  const result = await tickAutomationScheduler(db, 700);
  assert.deepEqual(result, { recovered: 1, failedBlocked: 1, unblocked: 1 });
  assert.equal(db.calls.length, 4);
  assert.deepEqual(db.calls.slice(1).map((call) => call.args), [
    [700, 700, 700, 100],
    [700, 100],
    [700, 700, 100],
  ]);
});

test("scheduler tick applies independent bounded maintenance budgets", async () => {
  const db = fakeDb({ changes: 1 });
  const result = await tickAutomationScheduler(db, 700, {
    recoveryLimit: 2,
    terminalDependencyLimit: 3,
    promotionLimit: 4,
  });
  assert.deepEqual(result, { recovered: 1, failedBlocked: 1, unblocked: 1 });
  assert.deepEqual(db.calls.map((call) => call.args), [
    [700, 700, 700, 2],
    [700, 3],
    [700, 700, 4],
  ]);
});

test("scheduler tick validates every maintenance budget before database access", async () => {
  for (const options of [
    { recoveryLimit: 0 },
    { recoveryLimit: 501 },
    { terminalDependencyLimit: 1.5 },
    { promotionLimit: -1 },
    { promotionLimit: "10" },
  ]) {
    const db = fakeDb();
    await assert.rejects(() => tickAutomationScheduler(db, 700, options), /Limit is invalid/);
    assert.equal(db.calls.length, 0);
  }
  const invalidNow = fakeDb();
  await assert.rejects(() => tickAutomationScheduler(invalidNow, -1), /now/);
  assert.equal(invalidNow.calls.length, 0);
});


test("lane-scoped claims isolate all five lanes and preserve global compatibility", async () => {
  const makeRows = (lane) => fakeDb({ all: [{
    id: "task-1", task_key: "A-1", lane, title: "A", description: "",
    priority: 90, payload_json: "{}", attempt_count: 1, max_attempts: 3,
    lease_token: "a".repeat(32), lease_expires_at: 420,
  }] });
  const lanes = ["agent_interconnect", "security_permissions", "billing_operations", "platform_operations", "quality_infrastructure"];
  for (const lane of lanes) {
    const db = makeRows(lane);
    const rows = await claimReadyAutomationTasks(db, "runner-1", { now: 300, lane });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].lane, lane);
    assert.deepEqual(db.calls[0].args.slice(4, 6), [lane, lane]);
    assert.match(db.calls[0].sql, /\(\? IS NULL OR t\.lane=\?\)/);
  }
  const global = makeRows("agent_interconnect");
  await claimReadyAutomationTasks(global, "runner-1", { now: 300, lane: null });
  assert.deepEqual(global.calls[0].args.slice(4, 6), [null, null]);
  const invalid = fakeDb();
  await assert.rejects(() => claimReadyAutomationTasks(invalid, "runner-1", { now: 300, lane: "unknown" }), /lane/);
  assert.equal(invalid.calls.length, 0);
});

test("claim, renewal and failure reject timestamp overflow before database access", async () => {
  const claim = fakeDb();
  await assert.rejects(() => claimReadyAutomationTasks(claim, "runner-1", { now: Number.MAX_SAFE_INTEGER, leaseSeconds: 15 }), /lease expiry/);
  assert.equal(claim.calls.length, 0);
  const renew = fakeDb();
  await assert.rejects(() => renewAutomationTaskLease(renew, "A-1", "b".repeat(32), Number.MAX_SAFE_INTEGER, 15), /lease expiry/);
  assert.equal(renew.calls.length, 0);
  const fail = fakeDb();
  await assert.rejects(() => failAutomationTask(fail, "A-1", "c".repeat(32), "runner_timeout", Number.MAX_SAFE_INTEGER), /retry timestamp/);
  assert.equal(fail.calls.length, 0);
});

test("scheduler rejects invalid timestamps and lease identities before database access", async () => {
  const db = fakeDb();
  await assert.rejects(() => refreshBlockedAutomationTasks(db, -1), /now/);
  await assert.rejects(() => recoverExpiredAutomationLeases(db, Number.MAX_SAFE_INTEGER + 1), /now/);
  await assert.rejects(() => completeAutomationTask(db, "A-1", "not-a-token", 100), /lease identity/);
  assert.equal(db.calls.length, 0);
});

test("lane pause controls are persisted, bounded and clear reasons on resume", async () => {
  const pausedDb = fakeDb({ first: { lane: "billing_operations", is_paused: 1, reason: "capacity review", updated_at: 800 } });
  assert.deepEqual(await setAutomationLanePaused(pausedDb, "billing_operations", true, {
    now: 800, reason: "capacity review",
  }), { lane: "billing_operations", paused: true, reason: "capacity review", updatedAt: 800 });
  assert.match(pausedDb.calls[0].sql, /INSERT INTO automation_lane_controls/);
  assert.match(pausedDb.calls[0].sql, /ON CONFLICT\(lane\) DO UPDATE/);
  assert.match(pausedDb.calls[0].sql, /RETURNING lane,is_paused,reason,updated_at/);
  assert.deepEqual(pausedDb.calls[0].args, ["billing_operations", 1, "capacity review", 800]);

  const resumedDb = fakeDb({ first: { lane: "billing_operations", is_paused: 0, reason: "", updated_at: 900 } });
  assert.deepEqual(await setAutomationLanePaused(resumedDb, "billing_operations", false, {
    now: 900, reason: "stale reason is cleared",
  }), { lane: "billing_operations", paused: false, reason: "", updatedAt: 900 });
  assert.deepEqual(resumedDb.calls[0].args, ["billing_operations", 0, "", 900]);
});

test("lane pause controls validate all inputs before database access", async () => {
  for (const [lane, paused, options] of [
    ["unknown", true, { now: 800 }],
    ["agent_interconnect", 1, { now: 800 }],
    ["agent_interconnect", true, { now: -1 }],
    ["agent_interconnect", true, { now: 800, reason: "x".repeat(241) }],
    ["agent_interconnect", true, { now: 800, reason: "bad\nreason" }],
  ]) {
    const db = fakeDb();
    await assert.rejects(() => setAutomationLanePaused(db, lane, paused, options));
    assert.equal(db.calls.length, 0);
  }
});

test("lane control listing is ordered and returns normalized pause states", async () => {
  const db = fakeDb({ all: [
    { lane: "agent_interconnect", is_paused: 1, reason: "review", updated_at: 100 },
    { lane: "billing_operations", is_paused: 0, reason: "", updated_at: 90 },
  ] });
  assert.deepEqual(await getAutomationLaneControls(db), [
    { lane: "agent_interconnect", paused: true, reason: "review", updatedAt: 100 },
    { lane: "billing_operations", paused: false, reason: "", updatedAt: 90 },
  ]);
  assert.match(db.calls[0].sql, /ORDER BY lane/);
});

test("paused lanes are excluded from atomic claims without changing lane/global filters", async () => {
  const db = fakeDb({ all: [] });
  await claimReadyAutomationTasks(db, "runner-1", { now: 300, lane: "billing_operations" });
  assert.match(db.calls[0].sql, /automation_lane_controls control WHERE control\.lane=t\.lane AND control\.is_paused=1/);
  assert.deepEqual(db.calls[0].args.slice(4, 6), ["billing_operations", "billing_operations"]);
  const global = fakeDb({ all: [] });
  await claimReadyAutomationTasks(global, "runner-1", { now: 300 });
  assert.deepEqual(global.calls[0].args.slice(4, 6), [null, null]);
});


test("scheduler health is lane-complete, aggregate-only and normalizes empty counts", async () => {
  const db = fakeDb({ all: [
    {
      lane: "agent_interconnect", is_paused: 1, total_count: 3, ready_count: 1,
      blocked_count: 1, leased_count: 1, completed_count: 0, failed_count: 0,
      cancelled_count: 0, oldest_ready_created_at: 100, earliest_lease_expires_at: 250,
    },
    {
      lane: "billing_operations", is_paused: 0, total_count: 0, ready_count: 0,
      blocked_count: 0, leased_count: 0, completed_count: 0, failed_count: 0,
      cancelled_count: 0, oldest_ready_created_at: null, earliest_lease_expires_at: null,
    },
  ] });
  assert.deepEqual(await getAutomationSchedulerHealth(db), [
    {
      lane: "agent_interconnect", paused: true, total: 3, ready: 1, blocked: 1,
      leased: 1, completed: 0, failed: 0, cancelled: 0,
      oldestReadyCreatedAt: 100, earliestLeaseExpiresAt: 250,
    },
    {
      lane: "billing_operations", paused: false, total: 0, ready: 0, blocked: 0,
      leased: 0, completed: 0, failed: 0, cancelled: 0,
      oldestReadyCreatedAt: null, earliestLeaseExpiresAt: null,
    },
  ]);
  const sql = db.calls[0].sql;
  assert.match(sql, /LEFT JOIN automation_tasks/);
  assert.match(sql, /GROUP BY c\.lane,c\.is_paused ORDER BY c\.lane/);
  assert.match(sql, /MIN\(CASE WHEN t\.status='ready' THEN t\.created_at END\)/);
  assert.match(sql, /MIN\(CASE WHEN t\.status='leased' THEN t\.lease_expires_at END\)/);
  assert.doesNotMatch(sql, /payload_json|lease_token|lease_owner|description|task_key/);
});


test("task payload serialization rejects values that do not persist as a JSON object before database access", async () => {
  const cyclic = {};
  cyclic.self = cyclic;
  const invalidPayloads = [
    { toJSON: () => undefined },
    { toJSON: () => null },
    { toJSON: () => "not-an-object" },
    { toJSON: () => 7 },
    { value: 1n },
    cyclic,
  ];
  for (const payload of invalidPayloads) {
    const db = fakeDb();
    await assert.rejects(() => createAutomationTask(db, {
      taskKey: "PAYLOAD-INVALID", lane: "quality_infrastructure", title: "Invalid payload", payload,
    }, { now: 100, id: "payload-invalid" }));
    assert.equal(db.calls.length, 0);
  }
});

test("task payload enforces the serialized UTF-8 byte limit at the exact boundary", async () => {
  const exactJson = JSON.stringify({ blob: "x".repeat(16373) });
  assert.equal(new TextEncoder().encode(exactJson).byteLength, 16384);
  const accepted = fakeDb();
  await createAutomationTask(accepted, {
    taskKey: "PAYLOAD-EXACT", lane: "quality_infrastructure", title: "Exact byte boundary",
    payload: { blob: "x".repeat(16373) },
  }, { now: 100, id: "payload-exact" });
  assert.equal(accepted.calls.length, 2);
  assert.equal(accepted.calls[1].args[8], exactJson);

  const oversized = fakeDb();
  await assert.rejects(() => createAutomationTask(oversized, {
    taskKey: "PAYLOAD-OVER", lane: "quality_infrastructure", title: "Over byte boundary",
    payload: { blob: "x".repeat(16374) },
  }, { now: 100, id: "payload-over" }), /too large/);
  assert.equal(oversized.calls.length, 0);
});

test("task payload preserves JSON object output from custom serialization", async () => {
  const db = fakeDb();
  const result = await createAutomationTask(db, {
    taskKey: "PAYLOAD-TOJSON", lane: "quality_infrastructure", title: "Custom JSON object",
    payload: { secret: "discarded", toJSON() { return { safe: true, version: 1 }; } },
  }, { now: 100, id: "payload-tojson" });
  assert.equal(result.created, true);
  assert.equal(db.calls[1].args[8], '{"safe":true,"version":1}');
});
