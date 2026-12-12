import test from "node:test";
import assert from "node:assert/strict";
import { appendAuditEvent, listAuditEvents, handleAuditRequest } from "./api-key-audit.js";

function db(rows = [], cursor = null) {
  const calls = [];
  return { calls, prepare(sql) { return { bind(...args) { return {
    async first() { calls.push({ sql, args }); return cursor; },
    async run() { calls.push({ sql, args }); return { meta: { changes: 1 } }; },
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
  assert.deepEqual(store.calls[0].args, ["tenant-1", 1, 200, "", "", "", "", "", "", "", "", "", "", "", 2]);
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
  assert.deepEqual(store.calls[0].args, ["tenant-1", 1, 200, "", "api_key.revoked", "api_key.revoked",
    "api_key", "api_key", "success", "success", "key-1", "key-1", "", "", 6]);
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
  for (const query of ["?outcome=", "?action=x&action=y", "?resourceType=api_key&resourceType=agent", "?actorKeyId=", "?resourceId="]) {
    const response = await handleAuditRequest(new Request("https://hub/v1/audit/events" + query), store,
      { tenantId: "tenant-1", scopes: ["audit:read"] });
    assert.equal(response.status, 400, query);
  }
  assert.equal(store.calls.length, 0);
});


test("audit history filters by resourceId within the authenticated tenant", async () => {
  const store = db([{ id: "evt-1", actor_key_id: "key-1", action: "api_key.revoked",
    resource_type: "api_key", resource_id: "key-2", outcome: "success",
    metadata_json: "{}", occurred_at: 123 }]);
  const result = await listAuditEvents(store, "tenant-1", { since: 1, until: 200, resourceId: "key-2" });
  assert.equal(result.items[0].resourceId, "key-2");
  assert.ok(store.calls[0].sql.includes("tenant_id=?"));
  assert.ok(store.calls[0].sql.includes("(?='' OR resource_id=?)"));
  assert.deepEqual(store.calls[0].args, ["tenant-1", 1, 200, "", "", "", "", "", "", "", "", "", "key-2", "key-2", 51]);
  const invalid = db();
  await assert.rejects(() => listAuditEvents(invalid, "tenant-1", { since: 1, until: 200, resourceId: "bad id" }), /resourceId is invalid/);
  assert.equal(invalid.calls.length, 0);
});

test("audit pagination uses stable occurred_at/id keyset and resolves cursor within tenant, time and filters",async()=>{
 const store=db([
  {id:"evt-c",actor_key_id:"key-1",action:"api_key.revoked",resource_type:"api_key",resource_id:"key-2",outcome:"success",metadata_json:"{}",occurred_at:123},
  {id:"evt-d",actor_key_id:"key-1",action:"api_key.revoked",resource_type:"api_key",resource_id:"key-2",outcome:"success",metadata_json:"{}",occurred_at:124},
 ],{id:"evt-b",occurred_at:123});
 const result=await listAuditEvents(store,"tenant-1",{since:100,until:200,limit:2,after:"evt-b",action:"api_key.revoked",resourceId:"key-2"});
 assert.equal(result.items[0].id,"evt-c");
 assert.ok(store.calls[0].sql.includes("WHERE tenant_id=? AND id=? AND occurred_at>=? AND occurred_at<?"));
 assert.deepEqual(store.calls[0].args,["tenant-1","evt-b",100,200,"api_key.revoked","api_key.revoked","","","", "", "", "", "key-2","key-2"]);
 assert.ok(store.calls[1].sql.includes("occurred_at>? OR (occurred_at=? AND id>?)"));
 assert.ok(store.calls[1].sql.includes("ORDER BY occurred_at ASC,id ASC"));
 assert.deepEqual(store.calls[1].args,["tenant-1",100,200,"api_key.revoked","api_key.revoked","","","", "", "", "", "", "key-2","key-2",123,123,"evt-b",3]);
});
test("audit cursor from another tenant, time window or active filter fails before page query",async()=>{
 const store=db([] ,null);
 await assert.rejects(()=>listAuditEvents(store,"tenant-1",{since:100,until:200,after:"evt-foreign",action:"api_key.revoked"}),/cursor is invalid/);
 assert.equal(store.calls.length,1);
 assert.ok(store.calls[0].sql.includes("tenant_id=? AND id=? AND occurred_at>=? AND occurred_at<?"));
});
