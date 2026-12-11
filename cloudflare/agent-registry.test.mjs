import test from "node:test";
import assert from "node:assert/strict";
import { registerAgent, listAgents, discoverAgents, heartbeatAgent, disableAgent, getAgentHealthSummary, handleAgentRequest } from "./agent-registry.js";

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
  assert.match(db.calls[0].sql, /WHERE tenant_id=\? AND \(\?='' OR status=\?\) AND id>\?/);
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
  assert.match(db.calls[0].sql, /WHERE tenant_id=\? AND \(\?='' OR status=\?\) AND id>\?/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", "disabled", "disabled", "", 6]);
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
  assert.deepEqual(db.calls[0].args, ["tenant-1", "active", "active", "", 51]);
});


test("Agent health summary is tenant-scoped and reports bounded stale-active counts without writes", async () => {
  const calls = [];
  const db = { prepare(sql) { return { bind(...args) { return { async first() {
    calls.push({ sql, args });
    return { total_count: 5, pending_count: 1, active_count: 2, unavailable_count: 1, disabled_count: 1, stale_active_count: 1 };
  } }; } }; } };
  const result = await getAgentHealthSummary(db, "tenant-1", { staleAfter: 300 }, 1000);
  assert.deepEqual(result, { total: 5, pending: 1, active: 2, unavailable: 1, disabled: 1, staleActive: 1, staleAfter: 300 });
  assert.ok(calls[0].sql.includes("updated_at<?"));
  assert.ok(calls[0].sql.includes("FROM agents WHERE tenant_id=?"));
  assert.deepEqual(calls[0].args, [700, "tenant-1"]);
});

test("Agent health summary rejects invalid freshness windows before database access", async () => {
  const calls = [];
  const db = { prepare() { return { bind() { return { async first() { calls.push("first"); return null; } }; } }; } };
  for (const staleAfter of [0, 59, 604801, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(() => getAgentHealthSummary(db, "tenant-1", { staleAfter }, 1000));
  }
  assert.equal(calls.length, 0);
});

test("Agent health HTTP route enforces read scope and strict query validation before DB", async () => {
  const calls = [];
  const db = { prepare(sql) { return { bind(...args) { return { async first() {
    calls.push({ sql, args });
    return { total_count: 0, pending_count: 0, active_count: 0, unavailable_count: 0, disabled_count: 0, stale_active_count: 0 };
  } }; } }; } };
  const denied = await handleAgentRequest(new Request("https://hub/v1/agents/health"), db, {
    tenantId: "tenant-1", scopes: [],
  });
  assert.equal(denied.status, 403);
  assert.equal(calls.length, 0);
  for (const query of ["?staleAfter=", "?staleAfter=abc", "?staleAfter=60&staleAfter=120", "?unknown=1", "?staleAfter=59"]) {
    const invalid = await handleAgentRequest(new Request("https://hub/v1/agents/health" + query), db, {
      tenantId: "tenant-1", scopes: ["agents:read"],
    });
    assert.equal(invalid.status, 400, query);
  }
  assert.equal(calls.length, 0);
  const ok = await handleAgentRequest(new Request("https://hub/v1/agents/health?staleAfter=600"), db, {
    tenantId: "tenant-1", scopes: ["agents:read"],
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { total: 0, pending: 0, active: 0, unavailable: 0, disabled: 0, staleActive: 0, staleAfter: 600 });
  assert.ok(Number.isSafeInteger(calls[0].args[0]));
  assert.equal(calls[0].args[1], "tenant-1");
  assert.ok(calls[0].sql.includes("updated_at<?"));
});
