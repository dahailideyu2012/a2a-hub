import test from "node:test";
import assert from "node:assert/strict";
import { getAuditActionRiskDaily, getAuditActionRiskSummary, getAuditResourceRiskSummary } from "./audit-risk-analytics.js";
import { TOOL_DEFINITIONS } from "./mcp-server.js";

function dbMock(rows = []) {
  const calls = [];
  return { calls, prepare(sql) { return { bind(...args) { return { async all() { calls.push({ sql, args }); return { results: rows }; } }; } }; } };
}

test("audit action risk daily is UTC grouped, tenant-bound and aggregate-only", async () => {
  const db = dbMock([{ day: "2026-12-19", action: "keys.rotate", risk_event_count: 3, denied_count: 2, failure_count: 1, actor_count: 2 }]);
  const result = await getAuditActionRiskDaily(db, "tenant-1", { since: 100, until: 200 });
  assert.deepEqual(result.days, [{ day: "2026-12-19", action: "keys.rotate", riskEventCount: 3, deniedCount: 2, failureCount: 1, actorCount: 2 }]);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 200]);
  assert.match(db.calls[0].sql, /strftime\('%Y-%m-%d',occurred_at,'unixepoch'\)/);
  assert.match(db.calls[0].sql, /outcome IN \('denied','failure'\)/);
  assert.doesNotMatch(db.calls[0].sql, /actor_key_id\s*,|resource_id|metadata_json/);
});

test("audit action risk summary ranks by risk event count without exposing actors", async () => {
  const db = dbMock([{ action: "keys.rotate", risk_event_count: 4, denied_count: 3, failure_count: 1, actor_count: 2, first_occurred_at: 10, last_occurred_at: 20 }]);
  const result = await getAuditActionRiskSummary(db, "tenant-1", { since: 10, until: 20 });
  assert.equal(result.actions[0].riskEventCount, 4);
  assert.equal(result.actions[0].actorCount, 2);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 10, 20]);
  assert.match(db.calls[0].sql, /ORDER BY risk_event_count DESC,action ASC/);
  assert.equal((db.calls[0].sql.match(/actor_key_id/g) || []).length, 1);
  assert.ok(db.calls[0].sql.includes("COUNT(DISTINCT actor_key_id) AS actor_count"));
  assert.doesNotMatch(db.calls[0].sql.split(" FROM ")[0], /resource_id|metadata_json/);
});

test("audit resource risk summary returns resource types only", async () => {
  const db = dbMock([{ resource_type: "api_key", risk_event_count: 2, denied_count: 2, failure_count: 0, action_count: 1, first_occurred_at: 10, last_occurred_at: 20 }]);
  const result = await getAuditResourceRiskSummary(db, "tenant-1", { since: 10, until: 20 });
  assert.equal(result.resources[0].resourceType, "api_key");
  assert.equal(result.resources[0].riskEventCount, 2);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 10, 20]);
  assert.doesNotMatch(db.calls[0].sql.split(" FROM ")[0], /resource_id|actor_key_id|metadata_json/);
});

test("audit risk analytics reject invalid tenant and ranges before DB access", async () => {
  const db = dbMock();
  await assert.rejects(() => getAuditActionRiskDaily(db, "bad tenant", { since: 0, until: 1 }), /tenantId/);
  await assert.rejects(() => getAuditActionRiskSummary(db, "tenant-1", { since: 2, until: 1 }), /range/);
  await assert.rejects(() => getAuditResourceRiskSummary(db, "tenant-1", { since: 0, until: 367 * 86400 }), /366 days/);
  assert.equal(db.calls.length, 0);
});

test("all audit risk tools are registered with audit:read and unique names", () => {
  const names = ["audit.events.action_risk_daily", "audit.events.action_risk_summary", "audit.events.resource_risk_summary"];
  for (const name of names) {
    const tool = TOOL_DEFINITIONS.find(tool => tool.name === name);
    assert.ok(tool, name);
    assert.equal(tool.scope, "audit:read");
  }
  assert.equal(new Set(TOOL_DEFINITIONS.map(tool => tool.name)).size, TOOL_DEFINITIONS.length);
});
