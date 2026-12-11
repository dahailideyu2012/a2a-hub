import test from "node:test";
import assert from "node:assert/strict";
import { appendAuditEvent, listAuditEvents, handleAuditRequest } from "./api-key-audit.js";

function db(rows = [], cursorRow = null) {
  const calls = [];
  return { calls, prepare(sql) { return { bind(...args) { return {
    async run() { calls.push({ sql, args }); return { meta: { changes: 1 } }; },
    async all() { calls.push({ sql, args }); return { results: rows }; },
    async first() { calls.push({ sql, args }); return cursorRow; },
  }; } }; } };
}

test("audit append is tenant-bound and persists only sanitized metadata", async () => {
  const store = db();
  const result = await appendAuditEvent(store, { tenantId: "tenant-1", actorKeyId: "key-1",
    action: "api_key.revoked", resourceType: "api_key", resourceId: "key-2",
    outcome: "success", metadata: { reason: "operator_request" } }, 123);
  assert.ok(result.id);
  assert.match(store.calls[0].sql, /SELECT \?,id,/);
  assert.deepEqual(store.calls[0].args.slice(0, 8), [result.id, "key-1", "api_key.revoked", "api_key", "key-2", "success", '{"reason":"operator_request"}', 123]);
});

test("audit rejects secrets and oversized metadata", async () => {
  await assert.rejects(() => appendAuditEvent(db(), { tenantId: "t1", action: "key.created",
    resourceType: "api_key", outcome: "success", metadata: { apiKey: "raw-secret" } }), /sensitive/);
  await assert.rejects(() => appendAuditEvent(db(), { tenantId: "t1", action: "key.created",
    resourceType: "api_key", outcome: "success", metadata: { detail: "x".repeat(5000) } }), /4096/);
});

test("audit history is tenant-scoped, bounded and cursor-paginated", async () => {
  const store = db([{ id: "evt-1", actor_key_id: "key-1", action: "api_key.revoked",
    resource_type: "api_key", resource_id: "key-2", outcome: "success",
    metadata_json: '{"reason":"rotation"}', occurred_at: 123 }]);
  const result = await listAuditEvents(store, "tenant-1", { since: 1, until: 200, limit: 1 });
  assert.equal(result.items[0].action, "api_key.revoked");
  assert.match(store.calls[0].sql, /WHERE tenant_id=\?/);
  assert.deepEqual(store.calls[0].args, ["tenant-1", 1, 200, "", "", "", "", "", "", "", "", 2]);
  await assert.rejects(() => listAuditEvents(store, "tenant-1", { since: 0, until: 40000000 }), /366 days/);
});

test("audit history filters by action, resource type, outcome and actor within tenant", async () => {
  const store = db([{ id: "evt-1", actor_key_id: "key-1", action: "api_key.revoked",
    resource_type: "api_key", resource_id: "key-2", outcome: "success",
    metadata_json: "{}", occurred_at: 123 }]);
  const result = await listAuditEvents(store, "tenant-1", {
    since: 1, until: 200, limit: 5, action: "api_key.revoked",
    resourceType: "api_key", outcome: "success", actorKeyId: "key-1",
  });
  assert.equal(result.items[0].actorKeyId, "key-1");
  assert.match(store.calls[0].sql, /resource_type=\?/);
  assert.match(store.calls[0].sql, /outcome=\?/);
  assert.match(store.calls[0].sql, /actor_key_id=\?/);
  assert.deepEqual(store.calls[0].args, ["tenant-1", 1, 200, "api_key.revoked", "api_key.revoked",
    "api_key", "api_key", "success", "success", "key-1", "key-1", 6]);
  await assert.rejects(() => listAuditEvents(store, "tenant-1", { since: 1, until: 200, outcome: "unknown" }), /outcome is invalid/);
  await assert.rejects(() => listAuditEvents(store, "tenant-1", { since: 1, until: 200, actorKeyId: "bad id" }), /actorKeyId is invalid/);
});


test("audit cursor is resolved inside the same tenant, time range and filters", async () => {
  const cursor = { id: "evt-10", occurred_at: 150 };
  const page = [{ id: "evt-9", actor_key_id: "key-1", action: "api_key.revoked",
    resource_type: "api_key", resource_id: "key-2", outcome: "success",
    metadata_json: "{}", occurred_at: 149 }];
  const store = db(page, cursor);
  const result = await listAuditEvents(store, "tenant-1", {
    since: 100, until: 200, limit: 1, after: "evt-10",
    action: "api_key.revoked", resourceType: "api_key", outcome: "success", actorKeyId: "key-1",
  });
  assert.equal(result.items[0].id, "evt-9");
  assert.equal(result.nextCursor, null);
  assert.equal(store.calls.length, 2);
  assert.ok(store.calls[0].sql.includes("WHERE tenant_id=? AND id=? AND occurred_at>=? AND occurred_at<?"));
  assert.deepEqual(store.calls[0].args, ["tenant-1", "evt-10", 100, 200,
    "api_key.revoked", "api_key.revoked", "api_key", "api_key", "success", "success", "key-1", "key-1"]);
  assert.ok(store.calls[1].sql.includes("AND (occurred_at<? OR (occurred_at=? AND id<?))"));
  assert.ok(store.calls[1].sql.includes("ORDER BY occurred_at DESC,id DESC LIMIT ?"));
  assert.deepEqual(store.calls[1].args, ["tenant-1", 100, 200,
    "api_key.revoked", "api_key.revoked", "api_key", "api_key", "success", "success", "key-1", "key-1",
    150, 150, "evt-10", 2]);
});

test("audit rejects a missing or filter-mismatched cursor before the page query", async () => {
  const store = db([], null);
  await assert.rejects(() => listAuditEvents(store, "tenant-1", {
    since: 100, until: 200, after: "evt-foreign", action: "api_key.revoked",
  }), /cursor is not valid/);
  assert.equal(store.calls.length, 1);
  assert.ok(store.calls[0].sql.includes("WHERE tenant_id=? AND id=? AND occurred_at>=? AND occurred_at<?"));
  assert.deepEqual(store.calls[0].args, ["tenant-1", "evt-foreign", 100, 200,
    "api_key.revoked", "api_key.revoked", "", "", "", "", "", ""]);
});

test("audit chronological pages use the same tuple for seek and sort and expose limit-plus-one cursor", async () => {
  const rows = [
    { id: "evt-3", actor_key_id: null, action: "agent.created", resource_type: "agent",
      resource_id: "agent-3", outcome: "success", metadata_json: "{}", occurred_at: 300 },
    { id: "evt-2", actor_key_id: null, action: "agent.created", resource_type: "agent",
      resource_id: "agent-2", outcome: "success", metadata_json: "{}", occurred_at: 299 },
  ];
  const store = db(rows);
  const result = await listAuditEvents(store, "tenant-1", { since: 1, until: 400, limit: 1 });
  assert.deepEqual(result.items.map((item) => item.id), ["evt-3"]);
  assert.equal(result.nextCursor, "evt-3");
  assert.match(store.calls[0].sql, /ORDER BY occurred_at DESC,id DESC/);
  assert.equal(store.calls[0].args.at(-1), 2);
});

test("audit HTTP route checks scope before DB and rejects unknown parameters", async () => {
  const store = db();
  const denied = await handleAuditRequest(new Request("https://hub/v1/audit/events"), store, { tenantId: "tenant-1", scopes: [] });
  assert.equal(denied.status, 403);
  assert.equal(store.calls.length, 0);
  const invalid = await handleAuditRequest(new Request("https://hub/v1/audit/events?tenantId=tenant-2"), store,
    { tenantId: "tenant-1", scopes: ["audit:read"] });
  assert.equal(invalid.status, 400);
  for (const query of ["?outcome=", "?action=x&action=y", "?resourceType=api_key&resourceType=agent", "?actorKeyId="]) {
    const response = await handleAuditRequest(new Request("https://hub/v1/audit/events" + query), store,
      { tenantId: "tenant-1", scopes: ["audit:read"] });
    assert.equal(response.status, 400, query);
  }
  assert.equal(store.calls.length, 0);
});
