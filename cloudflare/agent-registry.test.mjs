import test from "node:test";
import assert from "node:assert/strict";
import { registerAgent, listAgents, discoverAgents, heartbeatAgent, disableAgent, updateAgent, handleAgentRequest } from "./agent-registry.js";

function mockDb({ row = null, rows = [], changes = 1 } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return { bind(...args) {
        return {
          async first() { calls.push({ sql, args }); return row; },
          async all() { calls.push({ sql, args }); return { results: rows }; },
          async run() { calls.push({ sql, args }); return { meta: { changes } }; },
        };
      } };
    },
  };
}

const dbRow = {
  id: "agent-1", tenant_id: "tenant-1", external_id: "workbuddy",
  display_name: "WorkBuddy", protocol: "a2a", endpoint: "https://agent.example/a2a",
  status: "active", capabilities_json: '{"messages":true,"skills":["code-review"]}',
  created_at: 1, updated_at: 2,
};

test("registration is tenant-scoped and normalizes capabilities", async () => {
  const db = mockDb({ row: dbRow });
  const agent = await registerAgent(db, "tenant-1", {
    externalId: "workbuddy", name: " WorkBuddy ", protocol: "a2a",
    endpoint: "https://agent.example/a2a", capabilities: { messages: true },
  }, 10);
  assert.equal(agent.tenantId, "tenant-1");
  assert.equal(agent.name, "WorkBuddy");
  assert.match(db.calls[0].sql, /ON CONFLICT\(tenant_id, external_id\)/);
  assert.equal(db.calls[0].args[1], "tenant-1");
});

test("registration rejects unsafe endpoints and oversized capabilities", async () => {
  await assert.rejects(() => registerAgent(mockDb(), "t", {
    externalId: "x", name: "X", protocol: "a2a", endpoint: "http://agent.example", capabilities: {},
  }), /public HTTPS/);
  await assert.rejects(() => registerAgent(mockDb(), "t", {
    externalId: "x", name: "X", protocol: "a2a", endpoint: "https://user:pass@agent.example", capabilities: {},
  }), /public HTTPS/);
  await assert.rejects(() => registerAgent(mockDb(), "t", {
    externalId: "x", name: "X", protocol: "a2a", endpoint: "https://127.0.0.1/agent", capabilities: {},
  }), /public HTTPS/);
  await assert.rejects(() => registerAgent(mockDb(), "t", {
    externalId: "x", name: "X", protocol: "a2a", capabilities: { blob: "x".repeat(17000) },
  }), /16 KiB/);
});

test("listing is tenant-filtered and cursor bounded", async () => {
  const db = mockDb({ rows: [dbRow, { ...dbRow, id: "agent-2" }, { ...dbRow, id: "agent-3" }] });
  const result = await listAgents(db, "tenant-1", { limit: 2 });
  assert.equal(result.items.length, 2);
  assert.equal(result.nextCursor, "agent-2");
  assert.match(db.calls[0].sql, /WHERE tenant_id=\? AND \(\?='' OR status=\?\) AND \(\?='' OR protocol=\?\) AND \(\?='' OR created_at>=\?\) AND \(\?='' OR created_at<\?\) AND id>\?/);
  assert.equal(db.calls[0].args[0], "tenant-1");
});

test("capability discovery returns active agents only", async () => {
  const db = mockDb({ rows: [dbRow] });
  const result = await discoverAgents(db, "tenant-1", "code-review");
  assert.deepEqual(result.items.map((item) => item.id), ["agent-1"]);
  assert.match(db.calls[0].sql, /tenant_id=\? AND status=\x27active\x27/);
  assert.deepEqual(db.calls[0].args.slice(0, 3), ["tenant-1", "code-review", "code-review"]);
});

test("heartbeat and disable operations include tenant predicate", async () => {
  const db = mockDb({ changes: 1 });
  assert.equal(await heartbeatAgent(db, "tenant-1", "agent-1", 10), true);
  assert.equal(await disableAgent(db, "tenant-1", "agent-1", 11), true);
  assert.match(db.calls[0].sql, /WHERE tenant_id=\? AND id=\?/);
  assert.equal(db.calls[0].args[1], "tenant-1");
});

test("HTTP handler enforces scopes before registration", async () => {
  const db = mockDb({ row: dbRow });
  const denied = await handleAgentRequest(new Request("https://hub/v1/agents", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ externalId: "wb", name: "WB", protocol: "a2a" }),
  }), db, { tenantId: "tenant-1", scopes: ["agents:read"] });
  assert.equal(denied.status, 403);
  assert.equal(db.calls.length, 0);
});

test("HTTP handler exposes capability discovery under read scope", async () => {
  const db = mockDb({ rows: [dbRow] });
  const response = await handleAgentRequest(new Request("https://hub/v1/agents/discover?capability=code-review"), db, {
    tenantId: "tenant-1", scopes: ["agents:read"],
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).items.length, 1);
});

test("HTTP handler lists tenant agents and rejects invalid limits", async () => {
  const db = mockDb({ rows: [dbRow] });
  const response = await handleAgentRequest(new Request("https://hub/v1/agents?limit=20"), db, {
    tenantId: "tenant-1", scopes: ["agents:read"],
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).items.length, 1);
  const bad = await handleAgentRequest(new Request("https://hub/v1/agents?limit=1000"), db, {
    tenantId: "tenant-1", scopes: ["agents:read"],
  });
  assert.equal(bad.status, 400);
});

test("capability discovery applies limit in SQL before pagination", async () => {
  const db = mockDb({ rows: [dbRow, { ...dbRow, id: "agent-2" }] });
  const result = await discoverAgents(db, "tenant-1", "code-review", { limit: 1 });
  assert.equal(result.items.length, 1);
  assert.equal(result.nextCursor, "agent-1");
  assert.equal(db.calls[0].args.at(-1), 2);
  await assert.rejects(() => discoverAgents(db, "tenant-1", "code-review", { limit: 101 }), /between 1 and 100/);
});
test("re-registering a disabled Agent cannot reactivate it", async () => {
  const db = mockDb({ row: { ...dbRow, status: "disabled" } });
  const agent = await registerAgent(db, "tenant-1", { externalId: "workbuddy", name: "WorkBuddy", protocol: "a2a" }, 20);
  assert.equal(agent.status, "disabled");
  assert.match(db.calls[0].sql, /CASE WHEN agents\.status='disabled' THEN 'disabled'/);
});


test("Agent inventory filters by lifecycle status within the tenant", async () => {
  const db = mockDb({ rows: [{ ...dbRow, status: "disabled" }] });
  const result = await listAgents(db, "tenant-1", { status: "disabled", limit: 5 });
  assert.equal(result.items[0].status, "disabled");
  assert.match(db.calls[0].sql, /WHERE tenant_id=\? AND \(\?='' OR status=\?\) AND \(\?='' OR protocol=\?\) AND \(\?='' OR created_at>=\?\) AND \(\?='' OR created_at<\?\) AND id>\?/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", "disabled", "disabled", "", "", "", "", "", "", "", 6]);
  await assert.rejects(() => listAgents(db, "tenant-1", { status: "unknown" }), /status is invalid/);
});

test("Agent inventory HTTP rejects unknown, duplicate and empty filters before DB", async () => {
  const db = mockDb({ rows: [dbRow] });
  const identity = { tenantId: "tenant-1", scopes: ["agents:read"] };
  for (const query of ["?status=", "?status=active&status=disabled", "?unknown=1"]) {
    const response = await handleAgentRequest(new Request("https://hub/v1/agents" + query), db, identity);
    assert.equal(response.status, 400, query);
  }
  assert.equal(db.calls.length, 0);
  const response = await handleAgentRequest(new Request("https://hub/v1/agents?status=active"), db, identity);
  assert.equal(response.status, 200);
  assert.deepEqual(db.calls[0].args, ["tenant-1", "active", "active", "", "", "", "", "", "", "", 51]);
});


test("Agent inventory filters by protocol with tenant and lifecycle predicates in SQL", async () => {
  const db = mockDb({ rows: [{ ...dbRow, protocol: "mcp" }] });
  const result = await listAgents(db, "tenant-1", { status: "active", protocol: "mcp", limit: 4 });
  assert.equal(result.items[0].protocol, "mcp");
  assert.match(db.calls[0].sql, /WHERE tenant_id=\? AND \(\?='' OR status=\?\) AND \(\?='' OR protocol=\?\) AND \(\?='' OR created_at>=\?\) AND \(\?='' OR created_at<\?\) AND id>\?/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", "active", "active", "mcp", "mcp", "", "", "", "", "", 5]);
  const invalidDb = mockDb();
  await assert.rejects(() => listAgents(invalidDb, "tenant-1", { protocol: "bad protocol" }), /protocol is invalid/);
  assert.equal(invalidDb.calls.length, 0);
});

test("Agent inventory time filters are tenant-bound and cursor-fenced", async () => {
  const db = mockDb({ row: { id: "agent-1" }, rows: [{ ...dbRow, id: "agent-2", created_at: 150 }] });
  const result = await listAgents(db, "tenant-1", { status: "active", protocol: "a2a", createdSince: 100, createdUntil: 200, after: "agent-1", limit: 5 });
  assert.equal(result.items[0].id, "agent-2");
  assert.equal(db.calls.length, 2);
  assert.match(db.calls[0].sql, /tenant_id=\? AND \(\?='' OR status=\?\).*created_at>=\?.*created_at<\?.*id=\?/);
  assert.match(db.calls[1].sql, /tenant_id=\? AND \(\?='' OR status=\?\).*created_at>=\?.*created_at<\?.*id>\?/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", "active", "active", "a2a", "a2a", 100, 100, 200, 200, "agent-1"]);
  assert.deepEqual(db.calls[1].args, ["tenant-1", "active", "active", "a2a", "a2a", 100, 100, 200, 200, "agent-1", 6]);
});

test("Agent inventory time filters reject invalid windows before DB", async () => {
  const db = mockDb();
  for (const options of [{ createdSince: -1 }, { createdSince: 1.5 }, { createdUntil: Number.MAX_SAFE_INTEGER + 1 }, { createdSince: 200, createdUntil: 100 }, { createdSince: 1, createdUntil: 1 + 367 * 86400 }]) {
    await assert.rejects(() => listAgents(db, "tenant-1", options));
  }
  assert.equal(db.calls.length, 0);
});

test("Agent inventory HTTP accepts bounded creation time filters and rejects malformed values before DB", async () => {
  const db = mockDb({ rows: [dbRow] });
  const identity = { tenantId: "tenant-1", scopes: ["agents:read"] };
  const response = await handleAgentRequest(new Request("https://hub/v1/agents?createdSince=100&createdUntil=200"), db, identity);
  assert.equal(response.status, 200);
  assert.deepEqual(db.calls[0].args, ["tenant-1", "", "", "", "", 100, 100, 200, 200, "", 51]);
  const invalidDb = mockDb();
  for (const query of ["?createdSince=x", "?createdSince=200&createdUntil=100", "?createdSince=1&createdSince=2", "?createdSince="]) {
    const invalid = await handleAgentRequest(new Request("https://hub/v1/agents" + query), invalidDb, identity);
    assert.equal(invalid.status, 400, query);
  }
  assert.equal(invalidDb.calls.length, 0);
});

test("Agent inventory HTTP validates protocol filters before database access", async () => {
  const db = mockDb({ rows: [dbRow] });
  const identity = { tenantId: "tenant-1", scopes: ["agents:read"] };
  for (const query of ["?protocol=", "?protocol=mcp&protocol=a2a", "?protocol=bad%20protocol", "?unknown=1"]) {
    const response = await handleAgentRequest(new Request("https://hub/v1/agents" + query), db, identity);
    assert.equal(response.status, 400, query);
  }
  assert.equal(db.calls.length, 0);
  const response = await handleAgentRequest(new Request("https://hub/v1/agents?status=active&protocol=a2a"), db, identity);
  assert.equal(response.status, 200);
  assert.deepEqual(db.calls[0].args, ["tenant-1", "active", "active", "a2a", "a2a", "", "", "", "", "", 51]);
});


test("Agent inventory update-time filters are tenant-bound and cursor-fenced", async () => {
  const db = mockDb({ row: { id: "agent-1" }, rows: [{ ...dbRow, id: "agent-2", updated_at: 150 }] });
  const result = await listAgents(db, "tenant-1", { status: "active", updatedSince: 100, updatedUntil: 200, after: "agent-1", limit: 5 });
  assert.equal(result.items[0].id, "agent-2");
  assert.equal(db.calls.length, 2);
  assert.ok(db.calls[0].sql.includes("updated_at>=?"));
  assert.ok(db.calls[0].sql.includes("updated_at<?"));
  assert.ok(db.calls[1].sql.includes("updated_at>=?"));
  assert.ok(db.calls[1].sql.includes("updated_at<?"));
  assert.deepEqual(db.calls[0].args, ["tenant-1", "active", "active", "", "", "", "", "", "", 100, 200, "agent-1"]);
  assert.deepEqual(db.calls[1].args, ["tenant-1", "active", "active", "", "", "", "", "", "", 100, 200, "agent-1", 6]);
});

test("Agent inventory update-time filters reject invalid windows and HTTP parameters before DB", async () => {
  const db = mockDb();
  for (const options of [{ updatedSince: -1 }, { updatedUntil: Number.MAX_SAFE_INTEGER + 1 }, { updatedSince: 200, updatedUntil: 100 }, { updatedSince: 1, updatedUntil: 1 + 367 * 86400 }]) {
    await assert.rejects(() => listAgents(db, "tenant-1", options));
  }
  assert.equal(db.calls.length, 0);
  const identity = { tenantId: "tenant-1", scopes: ["agents:read"] };
  const okDb = mockDb({ rows: [dbRow] });
  const ok = await handleAgentRequest(new Request("https://hub/v1/agents?updatedSince=100&updatedUntil=200"), okDb, identity);
  assert.equal(ok.status, 200);
  assert.ok(okDb.calls[0].sql.includes("updated_at>=?"));
  for (const query of ["?updatedSince=x", "?updatedUntil=-1", "?updatedSince=200&updatedUntil=100", "?updatedSince=1&updatedSince=2", "?updatedSince="]) {
    const invalidDb = mockDb();
    const response = await handleAgentRequest(new Request("https://hub/v1/agents" + query), invalidDb, identity);
    assert.equal(response.status, 400, query);
    assert.equal(invalidDb.calls.length, 0);
  }
});

test("Agent capability discovery filters protocol and fences cursor lookup", async () => {
  const db = mockDb({ row: dbRow, rows: [dbRow] });
  const result = await discoverAgents(db, "tenant-1", "code-review", { protocol: "a2a", after: "agent-0", limit: 5 });
  assert.equal(result.items.length, 1);
  assert.match(db.calls[0].sql, /SELECT id FROM agents WHERE tenant_id=\? AND status='active'/);
  assert.match(db.calls[0].sql, /\(\?='' OR protocol=\?\) AND id=\?/);
  assert.match(db.calls[1].sql, /\(\?='' OR protocol=\?\) AND id>\?/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", "code-review", "code-review", "a2a", "a2a", "agent-0"]);
  assert.deepEqual(db.calls[1].args, ["tenant-1", "code-review", "code-review", "a2a", "a2a", "agent-0", 6]);
});

test("Agent discovery HTTP enforces strict query validation before DB", async () => {
  const db = mockDb({ rows: [dbRow] });
  const identity = { tenantId: "tenant-1", scopes: ["agents:read"] };
  for (const query of [
    "?capability=code-review&protocol=",
    "?capability=code-review&protocol=a2a&protocol=mcp",
    "?capability=code-review&unknown=1",
    "?capability=code-review&limit=1x",
  ]) {
    const response = await handleAgentRequest(new Request("https://hub/v1/agents/discover" + query), db, identity);
    assert.equal(response.status, 400, query);
  }
  assert.equal(db.calls.length, 0);
  const response = await handleAgentRequest(new Request("https://hub/v1/agents/discover?capability=code-review&protocol=a2a&limit=10"), db, identity);
  assert.equal(response.status, 200);
  assert.deepEqual(db.calls[0].args, ["tenant-1", "code-review", "code-review", "a2a", "a2a", "", 11]);
});


test("metadata update is tenant-bound, preserves external identity and resets enabled agents to pending", async () => {
  const db = mockDb({ row: dbRow, changes: 1 });
  const updated = await updateAgent(db, "tenant-1", "agent-1", { name: "WorkBuddy v2", capabilities: { messages: true } }, 30);
  assert.equal(updated.name, "WorkBuddy v2");
  assert.equal(updated.status, "pending");
  assert.equal(updated.externalId, "workbuddy");
  assert.equal(db.calls[0].args[0], "tenant-1");
  assert.match(db.calls[0].sql, /WHERE tenant_id=\? AND id=\?/);
  assert.match(db.calls[1].sql, /UPDATE agents SET display_name=/);
  assert.deepEqual(db.calls[1].args.slice(-2), ["tenant-1", "agent-1"]);
});

test("metadata update cannot reactivate disabled agents or change immutable external identity", async () => {
  const disabled = { ...dbRow, status: "disabled" };
  const db = mockDb({ row: disabled, changes: 1 });
  const updated = await updateAgent(db, "tenant-1", "agent-1", { name: "Disabled agent" }, 31);
  assert.equal(updated.status, "disabled");
  await assert.rejects(() => updateAgent(mockDb({ row: dbRow }), "tenant-1", "agent-1", { externalId: "other" }, 31), /only name/);
});

test("metadata update rejects unsafe endpoint before write", async () => {
  const db = mockDb({ row: dbRow, changes: 1 });
  await assert.rejects(() => updateAgent(db, "tenant-1", "agent-1", { endpoint: "http://localhost" }, 32), /public HTTPS/);
  assert.equal(db.calls.length, 1);
});

test("HTTP metadata update enforces write scope before DB and updates tenant-owned Agent", async () => {
  const deniedDb = mockDb({ row: dbRow });
  const denied = await handleAgentRequest(new Request("https://hub/v1/agents/agent-1", {
    method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "x" }),
  }), deniedDb, { tenantId: "tenant-1", scopes: ["agents:read"] });
  assert.equal(denied.status, 403);
  assert.equal(deniedDb.calls.length, 0);

  const db = mockDb({ row: dbRow, changes: 1 });
  const response = await handleAgentRequest(new Request("https://hub/v1/agents/agent-1", {
    method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "WorkBuddy Updated" }),
  }), db, { tenantId: "tenant-1", scopes: ["agents:write"] });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).agent.name, "WorkBuddy Updated");
});
