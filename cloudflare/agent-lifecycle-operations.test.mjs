import test from "node:test";
import assert from "node:assert/strict";
import { markStaleAgentsUnavailable } from "./agent-lifecycle-operations.js";

function mock(rows = []) {
  const calls = [];
  return { calls, prepare(sql) { return { bind(...args) { return { async all() { calls.push({ sql, args }); return { results: rows }; } }; } }; } };
}

test("stale-agent sweep is tenant-scoped, bounded and heartbeat-race safe", async () => {
  const db = mock([{ id: "a1", external_id: "remote-1", updated_at: 700 }]);
  const result = await markStaleAgentsUnavailable(db, "tenant-1", { now: 1000, staleAfterSeconds: 300, limit: 20 });
  assert.equal(result.changed, 1);
  assert.equal(result.cutoff, 700);
  assert.deepEqual(db.calls[0].args, [1000, "tenant-1", 700, "tenant-1", 700, 20]);
  assert.match(db.calls[0].sql, /tenant_id=\? AND status='active' AND updated_at<=\?/);
  assert.match(db.calls[0].sql, /RETURNING id,external_id,updated_at/);
});

test("stale-agent sweep rejects invalid tenant and bounds before database access", async () => {
  const db = mock();
  await assert.rejects(() => markStaleAgentsUnavailable(db, "bad tenant", { now: 1000 }), /tenantId/);
  await assert.rejects(() => markStaleAgentsUnavailable(db, "tenant-1", { now: 1000, staleAfterSeconds: 1 }), /staleAfterSeconds/);
  await assert.rejects(() => markStaleAgentsUnavailable(db, "tenant-1", { now: 1000, limit: 501 }), /limit/);
  assert.equal(db.calls.length, 0);
});

test("empty sweep returns a stable zero-change result", async () => {
  const result = await markStaleAgentsUnavailable(mock(), "tenant-1", { now: 1000, staleAfterSeconds: 60 });
  assert.deepEqual(result.agents, []);
  assert.equal(result.changed, 0);
});
