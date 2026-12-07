import test from "node:test";
import assert from "node:assert/strict";
import { getUsageSummary, recordUsage, prepareUsageReservation, handleUsageRequest, PLAN_LIMITS } from "./usage-metering.js";

function fakeDb({ tenant = { plan_code: "free", status: "active" }, existing = null, used = 0, changes = 1 } = {}) {
  const calls = [];
  return { calls, prepare(sql) { return { bind(...args) { return {
    async first() {
      calls.push({ sql, args });
      if (sql.includes("SELECT plan_code FROM tenants")) return tenant;
      if (sql.includes("SELECT id,units")) return existing;
      if (sql.includes("SELECT id,status FROM tenants")) return tenant && { id: "tenant-1", status: tenant.status };
      if (sql.includes("SUM(u.units)")) return tenant && { plan_code: tenant.plan_code, used };
      return null;
    },
    async run() { calls.push({ sql, args }); return { meta: { changes } }; },
  }; } }; } };
}
test("usage summary is tenant-scoped and reports plan remaining", async () => {
  const db = fakeDb({ used: 125 });
  const summary = await getUsageSummary(db, "tenant-1", 1764547200);
  assert.equal(summary.limit, PLAN_LIMITS.free);
  assert.equal(summary.used, 125);
  assert.equal(summary.remaining, 875);
  const query = db.calls[0];
  assert.match(query.sql, /WHERE t.id=\?/);
  assert.equal(query.args[1], "tenant-1");
});
test("usage recording enforces the plan quota in the insert statement", async () => {
  const db = fakeDb({ used: 0 });
  const result = await recordUsage(db, { tenantId: "tenant-1", requestId: "req-1", eventType: "message.accepted", units: 2 }, 1764547200);
  const insert = db.calls.find((x) => x.sql?.startsWith("INSERT INTO usage_events"));
  assert.match(insert.sql, /SUM\(units\)/);
  assert.match(insert.sql, /ON CONFLICT\(tenant_id,request_id\) DO NOTHING/);
  assert.equal(result.accepted, true);
});
test("usage event types and units are bounded", async () => {
  await assert.rejects(() => recordUsage(fakeDb(), { tenantId: "t", requestId: "r", eventType: "unknown" }), /unsupported/);
  await assert.rejects(() => recordUsage(fakeDb(), { tenantId: "t", requestId: "r", eventType: "task.completed", units: 0 }), /units/);
});
test("usage read route enforces usage scope before database access", async () => {
  const db = fakeDb();
  const response = await handleUsageRequest(new Request("https://hub/v1/usage"), db, { tenantId: "tenant-1", scopes: [] });
  assert.equal(response.status, 403);
  assert.equal(db.calls.length, 0);
});

test("same usage request id with changed units is rejected", async () => {
  const existing = { id: "usage-1", units: 1, event_type: "message.accepted", api_key_id: null, agent_id: null };
  const db = fakeDb({ existing, used: 1 });
  await assert.rejects(
    () => recordUsage(db, { tenantId: "tenant-1", requestId: "req-1", eventType: "message.accepted", units: 2 }, 1764547200),
    (error) => error.code === "idempotency_conflict"
  );
});

test("usage reservation accepts task submission events and returns a quota-guarded batch statement", async () => {
  let selected;
  const db = { prepare(sql) { return { sql, bind(...args) { return {
    sql, args,
    async first() { selected = { sql, args }; return { plan_code: "free" }; },
  }; } }; } };
  const reservation = await prepareUsageReservation(db, {
    tenantId: "tenant-1", apiKeyId: "key-1", agentId: "agent-1",
    eventType: "task.submitted", requestId: "task:" + "x".repeat(128), units: 1,
  }, 1764547200);
  assert.match(selected.sql, /status='active'/);
  assert.equal(reservation.limit, PLAN_LIMITS.free);
  assert.equal(reservation.requestId.length, 133);
  assert.match(reservation.statement.sql, /SUM\(units\)/);
  assert.match(reservation.statement.sql, /ON CONFLICT\(tenant_id,request_id\) DO NOTHING/);
});
