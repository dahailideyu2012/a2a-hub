import test from "node:test";
import assert from "node:assert/strict";
import { appendAuditEvent, listAuditEvents, getAuditDailySummary, getAuditActorSummary, getAuditResourceSummary, getAuditOutcomeSummary, getAuditTopActions, handleAuditRequest, exportAuditEventsCsv } from "./api-key-audit.js";

function db(rows = []) {
  const calls = [];
  return { calls, prepare(sql) { return { bind(...args) { return {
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


test("audit history resourceId filter is tenant-scoped and cursor-fenced", async () => {
  const calls = [];
  const store = { prepare(sql) { return { bind(...args) { return {
    async first() { calls.push({ sql, args }); return { id: "audit-cursor" }; },
    async all() { calls.push({ sql, args }); return { results: [{ id: "audit-next", actor_key_id: "key-1", action: "api_key.revoked", resource_type: "api_key", resource_id: "key-2", outcome: "success", metadata_json: "{}", occurred_at: 200 }] }; },
  }; } }; } };
  const result = await listAuditEvents(store, "tenant-1", { since: 100, until: 300, after: "audit-cursor", resourceId: "key-2" });
  assert.equal(result.items[0].resourceId, "key-2");
  assert.equal(calls.length, 2);
  assert.ok(calls[0].sql.includes("resource_id=?"));
  assert.ok(calls[1].sql.includes("resource_id=?"));
  assert.deepEqual(calls[0].args, ["tenant-1", 100, 300, "", "", "", "", "", "", "", "", "key-2", "audit-cursor"]);
  assert.deepEqual(calls[1].args, ["tenant-1", 100, 300, "", "", "", "", "", "", "", "", "key-2", "audit-cursor", 51]);
});

test("audit resourceId filter validates list and CSV HTTP requests before DB", async () => {
  const identity = { tenantId: "tenant-1", scopes: ["audit:read"] };
  const validDb = db([{ id: "evt-1", actor_key_id: "key-1", action: "api_key.revoked", resource_type: "api_key", resource_id: "key-2", outcome: "success", metadata_json: "{}", occurred_at: 123 }]);
  const valid = await handleAuditRequest(new Request("https://hub/v1/audit/events?since=1&until=200&resourceId=key-2"), validDb, identity);
  assert.equal(valid.status, 200);
  assert.ok(validDb.calls[0].sql.includes("resource_id=?"));
  for (const path of ["/v1/audit/events", "/v1/audit/events/export.csv"]) {
    for (const query of ["?resourceId=", "?resourceId=bad%20id", "?resourceId=a&resourceId=b", "?unknown=1"]) {
      const store = db();
      const response = await handleAuditRequest(new Request("https://hub" + path + query), store, identity);
      assert.equal(response.status, 400, path + query);
      assert.equal(store.calls.length, 0);
    }
  }
  const exportDb = db([{ id: "evt-1", actor_key_id: "key-1", action: "api_key.revoked", resource_type: "api_key", resource_id: "key-2", outcome: "success", metadata_json: "{}", occurred_at: 123 }]);
  const exported = await handleAuditRequest(new Request("https://hub/v1/audit/events/export.csv?since=1&until=200&resourceId=key-2"), exportDb, identity);
  assert.equal(exported.status, 200);
  assert.ok(exportDb.calls[0].sql.includes("resource_id=?"));
});

test("audit daily summary is tenant scoped and groups by UTC day, action and outcome",async()=>{
 const store=db([{day:"2026-12-18",action:"api_key.revoked",outcome:"success",event_count:2}]);
 const result=await getAuditDailySummary(store,"tenant-1",{since:100,until:200});
 assert.deepEqual(result.days,[{day:"2026-12-18",action:"api_key.revoked",outcome:"success",eventCount:2}]);
 assert.match(store.calls[0].sql,/WHERE tenant_id=\? AND occurred_at>=\? AND occurred_at<\?/);
 assert.deepEqual(store.calls[0].args,["tenant-1",100,200]);
});
test("audit actor summary exposes only actor identifiers and aggregate metadata",async()=>{
 const store=db([{actor_key_id:"key-1",action:"api_key.rotated",outcome:"success",event_count:3,first_occurred_at:110,last_occurred_at:190}]);
 const result=await getAuditActorSummary(store,"tenant-1",{since:100,until:200});
 assert.deepEqual(result.groups,[{actorKeyId:"key-1",action:"api_key.rotated",outcome:"success",eventCount:3,firstOccurredAt:110,lastOccurredAt:190}]);
 assert.match(store.calls[0].sql,/GROUP BY actor_key_id,action,outcome/);
 assert.deepEqual(store.calls[0].args,["tenant-1",100,200]);
 assert.doesNotMatch(store.calls[0].sql,/metadata_json|secret|token/i);
});
test("audit resource summary groups by safe resource type without resource IDs",async()=>{
 const store=db([{resource_type:"api_key",action:"api_key.revoked",outcome:"denied",event_count:1,first_occurred_at:120,last_occurred_at:120}]);
 const result=await getAuditResourceSummary(store,"tenant-1",{since:100,until:200});
 assert.equal(result.groups[0].resourceType,"api_key");
 assert.match(store.calls[0].sql,/GROUP BY resource_type,action,outcome/);
 assert.doesNotMatch(store.calls[0].sql,/resource_id|metadata_json/i);
});
test("audit summaries reject invalid and overlong ranges before database access",async()=>{
 const store=db();
 await assert.rejects(()=>getAuditDailySummary(store,"tenant-1",{since:200,until:100}),/range is invalid/);
 await assert.rejects(()=>getAuditActorSummary(store,"tenant-1",{since:0,until:367*86400}),/366 days/);
 assert.equal(store.calls.length,0);
});

test("audit outcome summary aggregates only outcome counts within the tenant",async()=>{
 const store=db([{outcome:"denied",event_count:4,first_occurred_at:110,last_occurred_at:190}]);
 const result=await getAuditOutcomeSummary(store,"tenant-1",{since:100,until:200});
 assert.deepEqual(result.groups,[{outcome:"denied",eventCount:4,firstOccurredAt:110,lastOccurredAt:190}]);
 assert.match(store.calls[0].sql,/WHERE tenant_id=\? AND occurred_at>=\? AND occurred_at<\?/);
 assert.doesNotMatch(store.calls[0].sql,/metadata_json|resource_id/i);
});
test("audit top actions applies bounded limit and deterministic ordering",async()=>{
 const store=db([{action:"api_key.rotated",outcome:"success",event_count:7,last_occurred_at:190}]);
 const result=await getAuditTopActions(store,"tenant-1",{since:100,until:200,limit:10});
 assert.equal(result.items[0].eventCount,7);
 assert.match(store.calls[0].sql,/ORDER BY event_count DESC,action ASC,outcome ASC LIMIT \?/);
 assert.deepEqual(store.calls[0].args,["tenant-1",100,200,10]);
 await assert.rejects(()=>getAuditTopActions(store,"tenant-1",{since:100,until:200,limit:51}),/limit must be 1-50/);
 assert.equal(store.calls.length,1);
});
