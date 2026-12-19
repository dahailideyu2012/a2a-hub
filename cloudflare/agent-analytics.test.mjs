import test from "node:test";
import assert from "node:assert/strict";
import { getAgentInventorySummary, getAgentActivityDaily, getAgentIdleSummary } from "./agent-analytics.js";

function dbMock(rows = []) {
  const calls = [];
  return { calls, prepare(sql) { return { bind(...args) { return { sql, args, async all() { calls.push({ sql, args }); return { results: rows }; } }; } }; } };
}

test("Agent inventory summary is tenant-scoped and deterministically grouped", async () => {
  const db = dbMock([{ status: "active", protocol: "a2a", agent_count: 2, first_created_at: 10, last_created_at: 20 }]);
  const result = await getAgentInventorySummary(db, "tenant-1");
  assert.deepEqual(result, { totalAgents: 2, groups: [{ status: "active", protocol: "a2a", agentCount: 2, firstCreatedAt: 10, lastCreatedAt: 20 }] });
  assert.deepEqual(db.calls[0].args, ["tenant-1"]);
  assert.match(db.calls[0].sql, /WHERE tenant_id=\?/);
  assert.match(db.calls[0].sql, /ORDER BY status ASC,protocol ASC/);
});

test("Agent daily activity counts distinct tenant Agents and usage units", async () => {
  const db = dbMock([{ day: "2026-12-18", active_agent_count: 2, event_count: 5, units: 19 }]);
  const result = await getAgentActivityDaily(db, "tenant-1", { since: 100, until: 200 });
  assert.deepEqual(result.days, [{ day: "2026-12-18", activeAgentCount: 2, eventCount: 5, units: 19 }]);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 200]);
  assert.match(db.calls[0].sql, /a\.tenant_id=u\.tenant_id/);
  assert.match(db.calls[0].sql, /u\.tenant_id=\?/);
  assert.match(db.calls[0].sql, /COUNT\(DISTINCT u\.agent_id\)/);
});

test("Agent idle summary counts only Agents without usage in the requested window", async () => {
  const db = dbMock([{ status: "active", protocol: "a2a", idle_agent_count: 3 }]);
  const result = await getAgentIdleSummary(db, "tenant-1", { since: 100, until: 200 });
  assert.equal(result.totalIdleAgents, 3);
  assert.deepEqual(db.calls[0].args, [100, 200, "tenant-1"]);
  assert.match(db.calls[0].sql, /LEFT JOIN usage_events/);
  assert.match(db.calls[0].sql, /u\.id IS NULL/);
  assert.match(db.calls[0].sql, /a\.tenant_id=\?/);
});

test("Agent analytics reject invalid tenants and ranges before querying", async () => {
  const db = dbMock();
  await assert.rejects(() => getAgentInventorySummary(db, "bad tenant"), /tenantId/);
  await assert.rejects(() => getAgentActivityDaily(db, "tenant-1", { since: 10, until: 10 }), /time range/);
  await assert.rejects(() => getAgentIdleSummary(db, "tenant-1", { since: 0, until: 367 * 86400 }), /366 days/);
  assert.equal(db.calls.length, 0);
});
