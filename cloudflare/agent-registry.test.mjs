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


test("Agent Discovery emits a versioned public card with allowlisted capability metadata", async () => {
  const row = {
    ...dbRow,
    endpoint: "https://agent.example/a2a?access_token=must-not-leak#fragment",
    capabilities_json: JSON.stringify({
      messages: true, streaming: false, pushNotifications: "yes",
      skills: ["code-review", "bad skill", "code-review", "../private"],
      secret: "must-not-leak", tenantPrivate: { internal: true },
    }),
  };
  const db = mockDb({ rows: [row] });
  const result = await discoverAgents(db, "tenant-1", "code-review");
  const card = result.items[0];
  assert.equal(card.capabilitiesVersion, 1);
  assert.deepEqual(card.capabilities, { messages: true, streaming: false, skills: ["code-review"] });
  assert.equal(card.endpoint, "https://agent.example/a2a");
  assert.equal(Object.hasOwn(card, "tenantId"), false);
  assert.equal(JSON.stringify(card).includes("must-not-leak"), false);
  assert.equal(JSON.stringify(card).includes("tenantPrivate"), false);
});

test("Agent Discovery omits legacy endpoints containing credentials or non-public hosts", async () => {
  const rows = [
    { ...dbRow, id: "agent-credentials", endpoint: "https://user:pass@agent.example/a2a" },
    { ...dbRow, id: "agent-local", endpoint: "https://localhost/a2a" },
  ];
  const db = mockDb({ rows });
  const result = await discoverAgents(db, "tenant-1", "code-review");
  assert.deepEqual(result.items.map((item) => item.endpoint), [null, null]);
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
