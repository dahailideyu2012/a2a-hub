import test from "node:test";
import assert from "node:assert/strict";
import { appendAuditEvent, listAuditEvents, getAuditEvent, handleAuditRequest, exportAuditEventsCsv } from "./api-key-audit.js";

function db(rows = []) {
  const calls = [];
  return { calls, prepare(sql) { return { bind(...args) { return {
    async run() { calls.push({ sql, args }); return { meta: { changes: 1 } }; },
    async first() { calls.push({ sql, args }); return rows[0] || null; },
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

test("audit history is tenant-scoped, bounded and cursor-paginated", async () => {
  const store = db([{ id: "evt-1", actor_key_id: "key-1", action: "api_key.revoked",
    resource_type: "api_key", resource_id: "key-2", outcome: "success",
    metadata_json: '{"reason":"rotation"}', occurred_at: 123 }]);
  const result = await listAuditEvents(store, "tenant-1", { since: 1, until: 200, limit: 1 });
  assert.equal(result.items[0].action, "api_key.revoked");
  assert.match(store.calls[0].sql, /WHERE tenant_id=\?/);
  assert.deepEqual(store.calls[0].args, ["tenant-1", 1, 200, "", "", "", "", "", "", "", "", "", 2]);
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
    "api_key", "api_key", "success", "success", "key-1", "key-1", "", 6]);
  await assert.rejects(() => listAuditEvents(store, "tenant-1", { since: 1, until: 200, outcome: "unknown" }), /outcome is invalid/);
  await assert.rejects(() => listAuditEvents(store, "tenant-1", { since: 1, until: 200, actorKeyId: "bad id" }), /actorKeyId is invalid/);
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


test("audit CSV export is tenant-scoped, bounded and excludes metadata and credentials", async () => {
  const store = db([{ id: "evt-1", actor_key_id: "key-1", action: "=api_key.revoked",
    resource_type: "api_key", resource_id: "key-2", outcome: "success", occurred_at: 123,
    metadata_json: '{"private":"must-not-export"}' }]);
  const response = await exportAuditEventsCsv(store, "tenant-1", {
    limit: 10, since: 1, until: 200, action: "api_key.revoked", resourceType: "api_key",
    outcome: "success", actorKeyId: "key-1",
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/csv/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.text();
  assert.ok(body.startsWith("id,actor_key_id,action,resource_type,resource_id,outcome,occurred_at\r\n"));
  assert.ok(body.includes("\"'=api_key.revoked\""));
  assert.ok(body.endsWith("\r\n"));
  assert.ok(!body.includes("metadata_json"));
  assert.ok(!body.includes("must-not-export"));
  assert.match(store.calls[0].sql, /WHERE tenant_id=\? AND occurred_at>=\? AND occurred_at</);
  assert.deepEqual(store.calls[0].args, ["tenant-1", 1, 200, "api_key.revoked", "api_key.revoked",
    "api_key", "api_key", "success", "success", "key-1", "key-1", 10]);
  await assert.rejects(() => exportAuditEventsCsv(db(), "tenant-1", { limit: 5001 }), /1-5000/);
});

test("audit CSV route requires audit:read before DB and rejects invalid filters", async () => {
  const deniedDb = db();
  const denied = await handleAuditRequest(new Request("https://hub/v1/audit/events/export.csv"), deniedDb,
    { tenantId: "tenant-1", scopes: ["billing:read"] });
  assert.equal(denied.status, 403);
  assert.equal(deniedDb.calls.length, 0);
  for (const query of ["?limit=1&limit=2", "?actorKeyId=", "?unknown=1", "?since=nope"]) {
    const store = db();
    const response = await handleAuditRequest(new Request("https://hub/v1/audit/events/export.csv" + query), store,
      { tenantId: "tenant-1", scopes: ["audit:read"] });
    assert.equal(response.status, 400, query);
    assert.equal(store.calls.length, 0);
  }
});

test("audit event cursor is resolved inside the same tenant and active filters", async () => {
  const calls = [];
  const store = { prepare(sql) { return { bind(...args) { return {
    async first() { calls.push({ sql, args }); return { id: "audit-cursor" }; },
    async all() { calls.push({ sql, args }); return { results: [{ id: "audit-next", actor_key_id: "key-1", action: "api_key.revoked", resource_type: "api_key", resource_id: "key-2", outcome: "success", metadata_json: "{}", occurred_at: 200 }] }; },
  }; } }; } };
  const result = await listAuditEvents(store, "tenant-1", {
    since: 100, until: 300, after: "audit-cursor", action: "api_key.revoked",
    resourceType: "api_key", outcome: "success", actorKeyId: "key-1", limit: 5,
  });
  assert.equal(result.items[0].id, "audit-next");
  assert.match(calls[0].sql, /tenant_id=\?.*action=\?.*resource_type=\?.*outcome=\?.*actor_key_id=\?.*id=\?/);
  assert.deepEqual(calls[0].args, ["tenant-1", 100, 300, "api_key.revoked", "api_key.revoked", "api_key", "api_key", "success", "success", "key-1", "key-1", "audit-cursor"]);
  assert.match(calls[1].sql, /tenant_id=\?.*action=\?.*resource_type=\?.*outcome=\?.*actor_key_id=\?.*id>\?/);
  assert.deepEqual(calls[1].args, ["tenant-1", 100, 300, "api_key.revoked", "api_key.revoked", "api_key", "api_key", "success", "success", "key-1", "key-1", "audit-cursor", 6]);
});

test("audit event cursor outside the current filters is rejected before page query", async () => {
  const calls = [];
  const store = { prepare(sql) { return { bind(...args) { return {
    async first() { calls.push({ sql, args }); return null; },
    async all() { calls.push({ sql, args }); return { results: [] }; },
  }; } }; } };
  await assert.rejects(() => listAuditEvents(store, "tenant-1", {
    since: 100, until: 300, after: "foreign-audit", action: "api_key.revoked",
  }), /cursor is invalid/);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /action=\?/);
});


test("audit event detail is tenant-bound and returns sanitized safe metadata", async () => {
 const store=db([{id:"evt-1",actor_key_id:"key-1",action:"api_key.revoked",resource_type:"api_key",resource_id:"key-2",outcome:"success",metadata_json:'{"reason":"rotation","label":"worker"}',occurred_at:123}]);
 const event=await getAuditEvent(store,"tenant-1","evt-1");
 assert.deepEqual(event,{id:"evt-1",actorKeyId:"key-1",action:"api_key.revoked",resourceType:"api_key",resourceId:"key-2",outcome:"success",metadata:{reason:"rotation",label:"worker"},occurredAt:123});
 assert.match(store.calls[0].sql,/WHERE tenant_id=\? AND id=\? LIMIT 1/);
 assert.deepEqual(store.calls[0].args,["tenant-1","evt-1"]);
 assert.doesNotMatch(store.calls[0].sql,/payload|signature|secret|raw_body/);
 assert.equal(await getAuditEvent(db([]),"tenant-1","foreign-event"),null);
 await assert.rejects(()=>getAuditEvent(db([]),"tenant-1","../unsafe"),/eventId is invalid/);
});

test("audit detail HTTP route checks scope before DB and hides missing or foreign events", async () => {
 const deniedDb=db([]);
 const denied=await handleAuditRequest(new Request("https://hub/v1/audit/events/evt-1"),deniedDb,{tenantId:"tenant-1",scopes:[]});
 assert.equal(denied.status,403);
 assert.equal(deniedDb.calls.length,0);

 const store=db([{id:"evt-1",actor_key_id:null,action:"api_key.revoked",resource_type:"api_key",resource_id:"key-2",outcome:"success",metadata_json:'{"apiKey":"secret"}',occurred_at:123}]);
 const response=await handleAuditRequest(new Request("https://hub/v1/audit/events/evt-1"),store,{tenantId:"tenant-1",scopes:["audit:read"]});
 assert.equal(response.status,200);
 assert.deepEqual((await response.json()).event.metadata,{});
 assert.deepEqual(store.calls[0].args,["tenant-1","evt-1"]);

 const missing=await handleAuditRequest(new Request("https://hub/v1/audit/events/foreign"),db([]),{tenantId:"tenant-1",scopes:["audit:read"]});
 assert.equal(missing.status,404);
 const invalid=await handleAuditRequest(new Request("https://hub/v1/audit/events/evt-1?tenantId=tenant-2"),db([]),{tenantId:"tenant-1",scopes:["audit:read"]});
 assert.equal(invalid.status,400);
});
