import test from "node:test";
import assert from "node:assert/strict";
import { createMessage, getMessage, listMessages, handleMessageRequest } from "./message-api.js";

function mockDb({ agent = { id: "agent-1" }, row = null, rows = [] } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      const statement = {
        sql, args: [],
        bind(...args) { this.args = args; return this; },
        async first() {
          calls.push({ sql, args: this.args });
          if (sql.startsWith("SELECT id FROM agents")) return agent;
          if (sql.includes("FROM tenants t LEFT JOIN plan_catalog")) return { plan_code: "free", included_units: 1000 };
          if (sql.includes("FROM usage_events WHERE tenant_id=? AND request_id=?")) return null;
          if (sql.includes("FROM messages WHERE tenant_id=? AND idempotency_key")) return row;
          if (sql.includes("FROM messages WHERE tenant_id=? AND id=?")) return row;
          return null;
        },
        async all() { calls.push({ sql, args: this.args }); return { results: rows }; },
        async run() { calls.push({ sql, args: this.args }); return { meta: { changes: 1 } }; },
      };
      return statement;
    },
    async batch(statements) {
      calls.push({ batch: statements.length });
      for (const statement of statements) calls.push({ sql: statement.sql, args: statement.args, inBatch: true });
      return [{ meta: { changes: 1 } }, { meta: { changes: 1 } }];
    },
  };
}
const identity = { tenantId: "tenant-1", keyId: "key-1", scopes: ["messages:send", "messages:read"] };
const saved = { id: "msg-1", tenant_id: "tenant-1", conversation_id: "c1", sender_agent_id: "agent-1",
  recipient_agent_id: null, payload_json: '{"text":"hello"}', status: "queued", created_at: 10, updated_at: 10 };

test("message creation verifies tenant-owned active sender and atomically writes message plus outbox", async () => {
  const db = mockDb({ row: saved });
  const result = await createMessage(db, identity, { conversationId: "c1", senderAgentId: "agent-1", idempotencyKey: "req-1", payload: { text: "hello" } }, 10);
  assert.equal(result.message.id, "msg-1");
  assert.equal(db.calls.find((x) => x.batch).batch, 3);
  assert.match(db.calls.find((x) => x.inBatch && x.sql?.startsWith("INSERT INTO usage_events")).sql, /SUM\(units\)/);
  assert.equal(db.calls.find((x) => x.sql?.startsWith("SELECT id FROM agents")).args[0], "tenant-1");
});
test("message submission rejects inactive or cross-tenant sender before writing", async () => {
  const db = mockDb({ agent: null });
  await assert.rejects(() => createMessage(db, identity, { conversationId: "c", senderAgentId: "other", idempotencyKey: "k", payload: {} }), /not active/);
  assert.equal(db.calls.some((x) => x.batch), false);
});
test("message submission requires send scope and bounds payload", async () => {
  await assert.rejects(() => createMessage(mockDb(), { tenantId: "t", scopes: [] }, { conversationId: "c", senderAgentId: "agent-1", idempotencyKey: "k", payload: {} }), /insufficient_scope/);
  await assert.rejects(() => createMessage(mockDb(), identity, { conversationId: "c", senderAgentId: "agent-1", idempotencyKey: "k", payload: { text: "x".repeat(70000) } }), /64 KiB/);
});
test("message listing is tenant-scoped and uses a bounded cursor", async () => {
  const db = mockDb({ rows: [saved] });
  const result = await listMessages(db, "tenant-1", { conversationId: "c1", limit: 10 });
  assert.equal(result.items.length, 1);
  const query = db.calls.find((x) => x.sql?.includes("ORDER BY created_at"));
  assert.match(query.sql, /WHERE tenant_id=\? AND conversation_id=\?/);
  assert.equal(query.args[0], "tenant-1");
});
test("HTTP handler denies read scope before querying", async () => {
  const db = mockDb();
  const response = await handleMessageRequest(new Request("https://hub/v1/messages"), db, { tenantId: "tenant-1", scopes: [] });
  assert.equal(response.status, 403);
  assert.equal(db.calls.length, 0);
});

test("cancel SQL refuses messages whose outbox item is no longer pending", async () => {
  const db = mockDb();
  await (await import("./message-api.js")).cancelMessage(db, "tenant-1", "msg-1", 20);
  const update = db.calls.find((x) => x.sql?.startsWith("UPDATE messages"));
  assert.match(update.sql, /EXISTS \(SELECT 1 FROM delivery_outbox/);
  assert.match(update.sql, /status='pending'/);
});

test("same idempotency key with changed payload is rejected", async () => {
  const existing = { ...saved, payload_json: '{"text":"old"}' };
  const db = mockDb({ row: existing });
  await assert.rejects(
    () => createMessage(db, identity, { conversationId: "c1", senderAgentId: "agent-1", idempotencyKey: "req-1", payload: { text: "new" } }, 20),
    (error) => error.code === "idempotency_conflict"
  );
});
test("message lookup binds tenant id in the read predicate", async () => {
  const db = mockDb({ row: saved });
  assert.equal((await getMessage(db, "tenant-1", "msg-1")).id, "msg-1");
  const query = db.calls.find((entry) => entry.sql?.includes("FROM messages WHERE tenant_id=? AND id=?"));
  assert.ok(query);
  assert.deepEqual(query.args, ["tenant-1", "msg-1"]);
});

test("message lookup never returns a colliding id owned by another tenant", async () => {
  const foreign = { ...saved, tenant_id: "tenant-2" };
  const calls = [];
  const db = { prepare(sql) { return { bind(...args) { return { async first() {
    calls.push({sql,args});
    if (!sql.includes("FROM messages")) return null;
    if (sql.includes("tenant_id=?") && args[0] !== foreign.tenant_id) return null;
    return foreign;
  }}; }}; } };
  assert.equal(await getMessage(db, "tenant-1", "msg-1"), null);
  assert.match(calls[0].sql, /WHERE tenant_id=\? AND id=\?/);
});

test("message acceptance is denied when the atomic usage reservation cannot be inserted", async () => {
  const db = mockDb({ row: null });
  await assert.rejects(
    () => createMessage(db, identity, { conversationId: "c1", senderAgentId: "agent-1", idempotencyKey: "over-limit", payload: { text: "hello" } }, 10),
    (error) => error.code === "quota_exceeded"
  );
  const batch = db.calls.filter((entry) => entry.inBatch);
  assert.equal(batch.length, 3);
  assert.ok(batch[0].sql.startsWith("INSERT INTO usage_events"));
  assert.ok(batch[1].sql.startsWith("INSERT OR IGNORE INTO messages"));
  assert.ok(batch[1].sql.includes("WHERE EXISTS (SELECT 1 FROM usage_events"));
  assert.ok(batch[2].sql.startsWith("INSERT INTO delivery_outbox"));
});

test("HTTP message submission returns 429 when the tenant monthly allowance is exhausted", async () => {
  const db = mockDb({ row: null });
  const response = await handleMessageRequest(new Request("https://hub/v1/messages", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ conversationId: "c1", senderAgentId: "agent-1", idempotencyKey: "over-limit-http", payload: { text: "hello" } }),
  }), db, identity);
  assert.equal(response.status, 429);
  assert.equal((await response.json()).error, "monthly_usage_quota_exceeded");
});


test("message listing rejects invalid conversation and cursor data before database access", async () => {
  for (const options of [
    { conversationId: "" },
    { conversationId: 7 },
    { cursor: "not-base64" },
    { cursor: btoa(JSON.stringify({ createdAt: -1, id: "msg-1" })) },
    { cursor: btoa(JSON.stringify({ createdAt: 1, id: "msg/1" })) },
  ]) {
    const db = mockDb();
    await assert.rejects(() => listMessages(db, "tenant-1", options));
    assert.equal(db.calls.length, 0, JSON.stringify(options));
  }
});

test("message collection rejects unknown, duplicate and empty query parameters before database access", async () => {
  for (const query of [
    "?unknown=1",
    "?limit=10&limit=20",
    "?conversationId=",
    "?limit=",
    "?cursor=not-base64",
  ]) {
    const db = mockDb();
    const response = await handleMessageRequest(new Request("https://hub/v1/messages" + query), db, identity);
    assert.equal(response.status, 400, query);
    assert.equal(db.calls.length, 0, query);
  }

  const db = mockDb({ rows: [saved] });
  const response = await handleMessageRequest(
    new Request("https://hub/v1/messages?conversationId=c1&limit=10"), db, identity
  );
  assert.equal(response.status, 200);
  const query = db.calls.find((entry) => entry.sql?.includes("ORDER BY created_at"));
  assert.deepEqual(query.args, ["tenant-1", "c1", 11]);
});

test("message item routes reject malformed and decoded path identifiers before database access", async () => {
  for (const path of ["/v1/messages/%ZZ", "/v1/messages/msg%2F1", "/v1/messages/%ZZ/cancel", "/v1/messages/msg%2F1/cancel"]) {
    const db = mockDb();
    const method = path.endsWith("/cancel") ? "POST" : "GET";
    const routeIdentity = method === "POST"
      ? { ...identity, scopes: [...identity.scopes, "messages:cancel"] }
      : identity;
    const response = await handleMessageRequest(new Request("https://hub" + path, { method }), db, routeIdentity);
    assert.equal(response.status, 400, path);
    assert.equal(db.calls.length, 0, path);
  }
});

test("message item routes decode valid percent-encoded identifiers exactly once", async () => {
  const db = mockDb({ row: saved });
  const response = await handleMessageRequest(new Request("https://hub/v1/messages/%6Dsg-1"), db, identity);
  assert.equal(response.status, 200);
  assert.deepEqual(db.calls[0].args, ["tenant-1", "msg-1"]);
});
