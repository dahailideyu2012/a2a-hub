import test from "node:test";
import assert from "node:assert/strict";
import { listExpiredAutomationLeaseRecoveryPreview, MAX_LIMIT } from "./scheduler-lease-recovery-preview.js";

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

const row = (id, task_key, lease_expires_at, attempt_count = 1, max_attempts = 3) => ({
  id, task_key, lane: "agent_interconnect", status: "leased", priority: 80,
  attempt_count, max_attempts, lease_expires_at, last_error_code: "retry_wait",
  lease_owner: "private-runner", lease_token: "private-token",
});

test("previews expired leases without exposing lease credentials or mutating state", async () => {
  const db = fakeDb([row("a".repeat(32), "TASK-1", 90)]);
  const result = await listExpiredAutomationLeaseRecoveryPreview(db, { now: 100 });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].predictedRecovery, "ready");
  assert.equal("leaseOwner" in result.items[0], false);
  assert.equal("leaseToken" in result.items[0], false);
  assert.match(db.calls[0].sql, /^SELECT /);
  assert.doesNotMatch(db.calls[0].sql, /^UPDATE /);
});

test("predicts failed when the expired task exhausted its attempt budget", async () => {
  const db = fakeDb([row("b".repeat(32), "TASK-2", 90, 3, 3)]);
  const result = await listExpiredAutomationLeaseRecoveryPreview(db, { now: 100 });
  assert.equal(result.items[0].predictedRecovery, "failed");
});

test("uses a stable expiry-and-id keyset cursor and limit plus one", async () => {
  const db = fakeDb([
    row("a".repeat(32), "TASK-1", 90),
    row("b".repeat(32), "TASK-2", 90),
    row("c".repeat(32), "TASK-3", 91),
  ]);
  const result = await listExpiredAutomationLeaseRecoveryPreview(db, {
    now: 100, limit: 2, cursor: `80:${"0".repeat(32)}`,
  });
  assert.equal(result.items.length, 2);
  assert.equal(result.hasMore, true);
  assert.equal(result.nextCursor, `90:${"b".repeat(32)}`);
  assert.match(db.calls[0].sql, /lease_expires_at>\?/);
  assert.match(db.calls[0].sql, /lease_expires_at=\? AND id>\?/);
  assert.match(db.calls[0].sql, /ORDER BY lease_expires_at ASC,id ASC LIMIT \?/);
  assert.equal(db.calls[0].args[5], 3);
});

test("returns no next cursor for a final page", async () => {
  const db = fakeDb([row("a".repeat(32), "TASK-1", 90)]);
  const result = await listExpiredAutomationLeaseRecoveryPreview(db, { now: 100, limit: 1 });
  assert.equal(result.hasMore, false);
  assert.equal(result.nextCursor, null);
});

test("validates now, limit and cursor before database access", async () => {
  const db = fakeDb();
  for (const now of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, undefined]) {
    await assert.rejects(() => listExpiredAutomationLeaseRecoveryPreview(db, { now }), /now/);
  }
  for (const limit of [0, -1, 1.5, MAX_LIMIT + 1, "10"]) {
    await assert.rejects(() => listExpiredAutomationLeaseRecoveryPreview(db, { now: 100, limit }), /limit/);
  }
  for (const cursor of ["", "abc", "-1:" + "a".repeat(32), "1:" + "g".repeat(32), "1:" + "a".repeat(32) + "x"]) {
    await assert.rejects(() => listExpiredAutomationLeaseRecoveryPreview(db, { now: 100, cursor }), /cursor/);
  }
  assert.equal(db.calls.length, 0);
});

test("sanitizes unexpected persisted error codes", async () => {
  const unsafe = { ...row("a".repeat(32), "TASK-1", 90), last_error_code: "token=secret\n" };
  const db = fakeDb([unsafe]);
  const result = await listExpiredAutomationLeaseRecoveryPreview(db, { now: 100 });
  assert.equal(result.items[0].lastErrorCode, null);
});

test("empty result has stable shape", async () => {
  const result = await listExpiredAutomationLeaseRecoveryPreview(fakeDb([]), { now: 100 });
  assert.deepEqual(result, { now: 100, limit: 50, items: [], hasMore: false, nextCursor: null });
});
