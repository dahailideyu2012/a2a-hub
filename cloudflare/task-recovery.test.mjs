import test from "node:test";
import assert from "node:assert/strict";
import { recoverStaleTaskExecutions } from "./task-queue.js";

function recoveryDb(rows = []) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return { bind(...args) {
        return {
          async all() {
            calls.push({ kind: "all", sql, args });
            return { results: rows };
          },
        };
      } };
    },
    async batch(statements) {
      calls.push({ kind: "batch", statements });
      return [{ meta: { changes: 2 } }, { meta: { changes: 1 } }];
    },
  };
}

test("stale task recovery requeues expired leases and dead-letters exhausted attempts", async () => {
  const db = recoveryDb([
    { id: "task-1", tenant_id: "tenant-1", status: "submitted", execution_attempts: 2 },
    { id: "task-2", tenant_id: "tenant-1", status: "failed", execution_attempts: 8 },
  ]);
  const result = await recoverStaleTaskExecutions(db, { now: 900, limit: 20, maxExecutionAttempts: 8 });
  assert.deepEqual(result, { scanned: 2, requeued: 2, exhausted: 1 });
  assert.match(db.calls[0].sql, /execution_lease_until<=\\?/);
  assert.match(db.calls[0].sql, /execution_lease_token=NULL/);
  assert.match(db.calls[0].sql, /execution_attempts>=\\?/);
  assert.equal(db.calls[0].args[0], 8);
  assert.equal(db.calls[0].args[1], 900);
  assert.equal(db.calls[0].args.at(-1), 20);
  assert.equal(db.calls[1].statements.length, 2);
});

test("stale task recovery avoids an unnecessary batch when no lease expired", async () => {
  const db = recoveryDb([]);
  const result = await recoverStaleTaskExecutions(db, { now: 1000 });
  assert.deepEqual(result, { scanned: 0, requeued: 0, exhausted: 0 });
  assert.equal(db.calls.length, 1);
});

test("stale task recovery validates batch limits", async () => {
  const db = recoveryDb([]);
  await assert.rejects(() => recoverStaleTaskExecutions(db, { limit: 0 }), RangeError);
  await assert.rejects(() => recoverStaleTaskExecutions(db, { maxExecutionAttempts: 0 }), RangeError);
});
