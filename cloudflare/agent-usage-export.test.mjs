import test from "node:test";
import assert from "node:assert/strict";
import { exportAgentUsageEventsCsv, handleAgentUsageExportRequest } from "./agent-usage-export.js";

function fakeDb({ agent = { id: "agent-1" }, events = [] } = {}) {
  const calls = [];
  return { calls, prepare(sql) { return { bind(...args) { return {
    async first() { calls.push({ sql, args }); return agent; },
    async all() { calls.push({ sql, args }); return { results: events }; },
  }; } }; } };
}

test("Agent usage CSV is tenant-bound, bounded, ordered and includes historical rows for disabled Agents", async () => {
  const db = fakeDb({ events: [{ id: "e1", event_type: "task.completed", units: 2, agent_id: "agent-1", api_key_id: null, occurred_at: 150 }] });
  const response = await exportAgentUsageEventsCsv(db, "tenant-1", "agent-1", { since: 100, until: 200, limit: 10, now: 100 });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-disposition"), /agent-usage-events\.csv/);
  const body = await response.text();
  assert.ok(body.includes("\r\n"));
  assert.ok(body.includes('"e1","task.completed","2","agent-1"'));
  assert.match(db.calls[0].sql, /FROM agents WHERE tenant_id=\? AND id=\?/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", "agent-1"]);
  assert.match(db.calls[1].sql, /WHERE tenant_id=\? AND agent_id=\? AND occurred_at>=\? AND occurred_at<\?/);
  assert.deepEqual(db.calls[1].args, ["tenant-1", "agent-1", 100, 200, 10]);
});

test("Agent usage CSV returns null for a missing or foreign Agent and rejects unsafe bounds", async () => {
  const missing = fakeDb({ agent: null });
  assert.equal(await exportAgentUsageEventsCsv(missing, "tenant-1", "agent-foreign", { since: 100, until: 200 }), null);
  assert.equal(missing.calls.length, 1);
  await assert.rejects(() => exportAgentUsageEventsCsv(fakeDb(), "tenant-1", "agent-1", { since: 100, until: 200, limit: 5001 }), /1-5000/);
  await assert.rejects(() => exportAgentUsageEventsCsv(fakeDb(), "tenant-1", "agent-1", { since: 100, until: 100 + 367 * 86400 }), /366 days/);
});

test("Agent usage CSV HTTP enforces both scopes and validates parameters before D1", async () => {
  const url = "https://hub/v1/agents/agent-1/usage/export.csv";
  const deniedDb = fakeDb();
  const denied = await handleAgentUsageExportRequest(new Request(url), deniedDb, { tenantId: "tenant-1", scopes: ["agents:read"] }, "agent-1");
  assert.equal(denied.status, 403);
  assert.equal(deniedDb.calls.length, 0);
  for (const query of ["?since=", "?limit=5001", "?unknown=1", "?since=1&since=2"]) {
    const db = fakeDb();
    const response = await handleAgentUsageExportRequest(new Request(url + query), db, { tenantId: "tenant-1", scopes: ["agents:read", "usage:read"] }, "agent-1");
    assert.equal(response.status, 400, query);
    assert.equal(db.calls.length, 0, query);
  }
});
