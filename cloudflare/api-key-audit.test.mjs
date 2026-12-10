import test from "node:test";
import assert from "node:assert/strict";
import { appendAuditEvent, listAuditEvents, handleAuditRequest } from "./api-key-audit.js";

function db(rows = [], firstRow = null) {
  const calls = [];
  return { calls, prepare(sql) { return { bind(...args) { return {
    async run() { calls.push({ sql, args }); return { meta: { changes: 1 } }; },
    async first() { calls.push({ sql, args }); return firstRow; },
    async all() { calls.push({ sql, args }); return { results: rows }; },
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

test("audit history uses tenant-scoped timestamp and id ordering with bounded lookahead", async () => {
  const store = db([{ id: "evt-1", actor_key_id: "key-1", action: "api_key.revoked",
    resource_type: "api_key", resource_id: "key-2", outcome: "success",
    metadata_json: '{"reason":"rotation"}', occurred_at: 123 },
    { id: "evt-2", actor_key_id: "key-1", action: "api_key.revoked",
      resource_type: "api_key", resource_id: "key-2", outcome: "success",
      metadata_json: '{"reason":"rotation"}', occurred_at: 123 }]);
  const result = await listAuditEvents(store, "tenant-1", { since: 1, until: 200, limit: 1 });
  assert.equal(result.items[0].action, "api_key.revoked");
  assert.equal(result.nextCursor, "evt-1");
  assert.match(store.calls[0].sql, /WHERE tenant_id=\?/);
  assert.match(store.calls[0].sql, /occurred_at>\? OR \(occurred_at=\? AND id>\?\)/);
  assert.match(store.calls[0].sql, /ORDER BY occurred_at ASC,id ASC/);
  assert.deepEqual(store.calls[0].args, ["tenant-1", 1, 200, 1, 1, "", "", "", 2]);
  await assert.rejects(() => listAuditEvents(store, "tenant-1", { since: 0, until: 40000000 }), /366 days/);
});

test("audit cursor lookup is tenant-, time- and action-scoped before seek pagination", async () => {
  const cursor = { id: "evt-0", occurred_at: 123 };
  const store = db([{ id: "evt-1", actor_key_id: null, action: "api_key.revoked",
    resource_type: "api_key", resource_id: "key-2", outcome: "success",
    metadata_json: "{}", occurred_at: 123 }], cursor);
  await listAuditEvents(store, "tenant-1", { since: 100, until: 200, limit: 10, after: "evt-0", action: "api_key.revoked" });
  assert.match(store.calls[0].sql, /WHERE tenant_id=\? AND id=\?/);
  assert.match(store.calls[0].sql, /occurred_at>=\? AND occurred_at<\?/);
  assert.deepEqual(store.calls[0].args, ["tenant-1", "evt-0", 100, 200, "api_key.revoked", "api_key.revoked"]);
  assert.deepEqual(store.calls[1].args, ["tenant-1", 100, 200, 123, 123, "evt-0", "api_key.revoked", "api_key.revoked", 11]);
  const missing = db([], null);
  await assert.rejects(() => listAuditEvents(missing, "tenant-1", { since: 100, until: 200, after: "evt-other" }), /cursor is invalid/);
  assert.equal(missing.calls.length, 1);
});

test("audit HTTP route checks scope before DB and rejects unknown parameters", async () => {
  const store = db();
  const denied = await handleAuditRequest(new Request("https://hub/v1/audit/events"), store, { tenantId: "tenant-1", scopes: [] });
  assert.equal(denied.status, 403);
  assert.equal(store.calls.length, 0);
  const invalid = await handleAuditRequest(new Request("https://hub/v1/audit/events?tenantId=tenant-2"), store,
    { tenantId: "tenant-1", scopes: ["audit:read"] });
  assert.equal(invalid.status, 400);
  assert.equal(store.calls.length, 0);
});
