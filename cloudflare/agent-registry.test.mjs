import test from "node:test";
import assert from "node:assert/strict";
import { registerAgent, listAgents, discoverAgents, heartbeatAgent, disableAgent, handleAgentRequest } from "./agent-registry.js";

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
  assert.match(db.calls[0].sql, /WHERE tenant_id=\? AND \(\?='' OR status=\?\) AND \(\?='' OR protocol=\?\) AND id>\?/);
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
  assert.match(db.calls[0].sql, /WHERE tenant_id=\? AND \(\?='' OR status=\?\) AND \(\?='' OR protocol=\?\) AND id>\?/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", "disabled", "disabled", "", "", "", 6]);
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
  assert.deepEqual(db.calls[0].args, ["tenant-1", "active", "active", "", "", "", 51]);
});


test("Agent inventory filters by protocol with tenant and lifecycle predicates in SQL", async () => {
  const db = mockDb({ rows: [{ ...dbRow, protocol: "mcp" }] });
  const result = await listAgents(db, "tenant-1", { status: "active", protocol: "mcp", limit: 4 });
  assert.equal(result.items[0].protocol, "mcp");
  assert.match(db.calls[0].sql, /WHERE tenant_id=\? AND \(\?='' OR status=\?\) AND \(\?='' OR protocol=\?\) AND id>\?/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", "active", "active", "mcp", "mcp", "", 5]);
  const invalidDb = mockDb();
  await assert.rejects(() => listAgents(invalidDb, "tenant-1", { protocol: "bad protocol" }), /protocol is invalid/);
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
  assert.deepEqual(db.calls[0].args, ["tenant-1", "active", "active", "a2a", "a2a", "", 51]);
});


test("Agent registry mutations reject invalid clocks before database access", async () => {
  const invalidValues = [-1, 1.5, NaN, Infinity, "100", Number.MAX_SAFE_INTEGER + 1];
  for (const now of invalidValues) {
    const registerDb = mockDb({ row: dbRow });
    await assert.rejects(() => registerAgent(registerDb, "tenant-1", {
      externalId: "workbuddy", name: "WorkBuddy", protocol: "a2a",
    }, now), /timestamp is invalid/);
    assert.equal(registerDb.calls.length, 0, "registerAgent must not access DB for invalid time");

    const heartbeatDb = mockDb();
    await assert.rejects(() => heartbeatAgent(heartbeatDb, "tenant-1", "agent-1", now), /timestamp is invalid/);
    assert.equal(heartbeatDb.calls.length, 0, "heartbeatAgent must not access DB for invalid time");

    const disableDb = mockDb();
    await assert.rejects(() => disableAgent(disableDb, "tenant-1", "agent-1", now), /timestamp is invalid/);
    assert.equal(disableDb.calls.length, 0, "disableAgent must not access DB for invalid time");
  }
});

test("Agent registry mutation clock accepts the maximum safe non-negative timestamp", async () => {
  const now = Number.MAX_SAFE_INTEGER;
  const registerDb = mockDb({ row: { ...dbRow, created_at: now, updated_at: now } });
  await registerAgent(registerDb, "tenant-1", {
    externalId: "workbuddy", name: "WorkBuddy", protocol: "a2a",
  }, now);
  assert.equal(registerDb.calls[0].args.at(-1), now);

  const heartbeatDb = mockDb();
  assert.equal(await heartbeatAgent(heartbeatDb, "tenant-1", "agent-1", now), true);
  assert.equal(heartbeatDb.calls[0].args[0], now);

  const disableDb = mockDb();
  assert.equal(await disableAgent(disableDb, "tenant-1", "agent-1", now), true);
  assert.equal(disableDb.calls[0].args[0], now);
});


test("capability discovery validates tenant identity and cursor before database access", async () => {
  const invalidTenant = mockDb();
  await assert.rejects(() => discoverAgents(invalidTenant, "../tenant", "code-review"), /tenantId is invalid/);
  assert.equal(invalidTenant.calls.length, 0);

  const invalidCursor = mockDb();
  await assert.rejects(() => discoverAgents(invalidCursor, "tenant-1", "code-review", { after: "../cursor" }), /cursor is invalid/);
  assert.equal(invalidCursor.calls.length, 0);

  const valid = mockDb({ rows: [dbRow] });
  const result = await discoverAgents(valid, "tenant-1", "code-review", { after: "agent-0", limit: 1 });
  assert.equal(result.items.length, 1);
  assert.deepEqual(valid.calls[0].args, ["tenant-1", "code-review", "code-review", "agent-0", 2]);
});


test("Agent discovery HTTP validates allowlisted unique query parameters before database access", async () => {
  const identity = { tenantId: "tenant-1", scopes: ["agents:read"] };
  const invalidQueries = [
    "?capability=code-review&capability=admin",
    "?capability=",
    "?capability=code-review&unknown=1",
    "?capability=code-review&limit=",
    "?capability=code-review&limit=1.5",
    "?capability=code-review&limit=101",
    "?capability=code-review&after=../cursor",
  ];
  for (const query of invalidQueries) {
    const db = mockDb();
    const response = await handleAgentRequest(new Request("https://hub/v1/agents/discover" + query), db, identity);
    assert.equal(response.status, 400, query);
    assert.equal(db.calls.length, 0, "invalid discovery query must not access DB");
  }

  const db = mockDb({ rows: [dbRow, { ...dbRow, id: "agent-2" }] });
  const response = await handleAgentRequest(new Request(
    "https://hub/v1/agents/discover?capability=code-review&limit=1&after=agent-0"
  ), db, identity);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).items.length, 1);
  assert.deepEqual(db.calls[0].args, ["tenant-1", "code-review", "code-review", "agent-0", 2]);
});


test("Agent item routes reject malformed and decoded path identifiers before database access", async () => {
  const identity = { tenantId: "tenant-1", scopes: ["agents:read", "agents:write"] };
  const routes = [
    ["GET", "/v1/agents/%ZZ", undefined, 400],
    ["GET", "/v1/agents/agent%2F1", undefined, 400],
    ["POST", "/v1/agents/%ZZ/heartbeat", undefined, 400],
    ["POST", "/v1/agents/agent%2F1/heartbeat", undefined, 400],
    ["DELETE", "/v1/agents/%ZZ", undefined, 400],
    ["DELETE", "/v1/agents/agent%2F1", undefined, 400],
  ];
  for (const [method, path, body, expectedStatus] of routes) {
    const db = mockDb({ row: dbRow, changes: 1 });
    const response = await handleAgentRequest(new Request("https://hub" + path, { method, body }), db, identity);
    assert.equal(response.status, expectedStatus, path);
    assert.equal(db.calls.length, 0, "invalid decoded Agent identifiers must not access DB");
  }
});

test("Agent item routes accept valid percent-encoded identifiers after decoding", async () => {
  const identity = { tenantId: "tenant-1", scopes: ["agents:read", "agents:write"] };
  const getDb = mockDb({ row: dbRow });
  const getResponse = await handleAgentRequest(new Request("https://hub/v1/agents/%61gent-1"), getDb, identity);
  assert.equal(getResponse.status, 200);
  assert.equal(getDb.calls[0].args[1], "agent-1");

  const heartbeatDb = mockDb({ changes: 1 });
  const heartbeatResponse = await handleAgentRequest(new Request("https://hub/v1/agents/%61gent-1/heartbeat", { method: "POST" }), heartbeatDb, identity);
  assert.equal(heartbeatResponse.status, 200);
  assert.equal(heartbeatDb.calls[0].args[2], "agent-1");

  const deleteDb = mockDb({ changes: 1 });
  const deleteResponse = await handleAgentRequest(new Request("https://hub/v1/agents/%61gent-1", { method: "DELETE" }), deleteDb, identity);
  assert.equal(deleteResponse.status, 200);
  assert.equal(deleteDb.calls[0].args[2], "agent-1");
});
