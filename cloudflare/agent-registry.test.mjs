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
  status: "active", capabilities_json: '{"messages":true,"skills":["code-review"],"agentVersion":"1.2.3","protocolVersion":"0.3.0","description":"Code review agent","defaultInputModes":["text/plain"],"defaultOutputModes":["text/plain"],"streaming":false,"pushNotifications":false,"stateTransitionHistory":false}',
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
  assert.match(db.calls[0].sql, /WHERE tenant_id=\? AND id>\?/);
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

test("capability discovery filters protocol and validates tenant cursor", async () => {
  const db = mockDb({ rows: [dbRow] });
  const result = await discoverAgents(db, "tenant-1", "code-review", { protocol: "a2a", limit: 10, after: "agent-0" });
  assert.equal(result.items.length, 1);
  assert.match(db.calls[0].sql, /AND \(\?='' OR protocol=\?\) AND id>\?/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", "code-review", "code-review", "a2a", "a2a", "agent-0", 11]);
  await assert.rejects(() => discoverAgents(db, "tenant-1", "code-review", { after: "../other" }), /cursor is invalid/);
  await assert.rejects(() => discoverAgents(db, "tenant-1", "code-review", { protocol: "bad protocol" }), /protocol is invalid/);
});

test("HTTP discovery accepts bounded filters and rejects unknown parameters", async () => {
  const db = mockDb({ rows: [dbRow] });
  const response = await handleAgentRequest(new Request("https://hub/v1/agents/discover?capability=code-review&protocol=a2a&limit=10&after=agent-0"), db, {
    tenantId: "tenant-1", scopes: ["agents:read"],
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).items.length, 1);
  const invalid = await handleAgentRequest(new Request("https://hub/v1/agents/discover?capability=code-review&tenantId=tenant-2"), db, {
    tenantId: "tenant-1", scopes: ["agents:read"],
  });
  assert.equal(invalid.status, 400);
});

test("A2A Agent Card is synthesized only for active tenant-owned A2A Agents", async () => {
  const db = mockDb({ row: dbRow });
  const response = await handleAgentRequest(new Request("https://hub/v1/agents/agent-1/card"), db, {
    tenantId: "tenant-1", scopes: ["agents:read"],
  });
  assert.equal(response.status, 200);
  const card = (await response.json()).agentCard;
  assert.equal(card.name, "WorkBuddy");
  assert.equal(card.url, "https://agent.example/a2a");
  assert.equal(card.protocolVersion, "0.3.0");
  assert.equal(card.skills[0].id, "code-review");
  assert.match(db.calls[0].sql, /WHERE tenant_id=\? AND id=\?/);
  assert.equal(db.calls[0].args[0], "tenant-1");
});

test("Agent Card requires read scope before database access and rejects non-A2A records", async () => {
  const db = mockDb({ row: dbRow });
  const denied = await handleAgentRequest(new Request("https://hub/v1/agents/agent-1/card"), db, {
    tenantId: "tenant-1", scopes: [],
  });
  assert.equal(denied.status, 403);
  assert.equal(db.calls.length, 0);
  const nonA2a = mockDb({ row: { ...dbRow, protocol: "http" } });
  const rejected = await handleAgentRequest(new Request("https://hub/v1/agents/agent-1/card"), nonA2a, {
    tenantId: "tenant-1", scopes: ["agents:read"],
  });
  assert.equal(rejected.status, 409);
});

test("Agent Card refuses to invent version, modalities or capabilities", async () => {
  const db = mockDb({ row: { ...dbRow, capabilities_json: '{"skills":["code-review"]}' } });
  const response = await handleAgentRequest(new Request("https://hub/v1/agents/agent-1/card"), db, {
    tenantId: "tenant-1", scopes: ["agents:read"],
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "agent_card_metadata_incomplete");
});

test("Agent Card revalidates persisted endpoints before publishing", async () => {
  const db = mockDb({ row: { ...dbRow, endpoint: "http://agent.example/a2a" } });
  const response = await handleAgentRequest(new Request("https://hub/v1/agents/agent-1/card"), db, {
    tenantId: "tenant-1", scopes: ["agents:read"],
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "agent_endpoint_unsafe");
});
