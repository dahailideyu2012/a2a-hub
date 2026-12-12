import test from "node:test";
import assert from "node:assert/strict";
import { getUsageSummary, recordUsage, prepareUsageReservation, handleUsageRequest, listUsageEvents, exportUsageEventsCsv, getApiKeyUsageSummary, handleApiKeyUsageRequest, listApiKeyUsageEvents, handleApiKeyUsageEventsRequest, PLAN_LIMITS } from "./usage-metering.js";

function fakeDb({ tenant = { plan_code: "free", status: "active" }, includedUnits, existing = null, used = 0, changes = 1, events = [], cursor = null, apiKeyUsage = null, apiKeyUsageCursor = null } = {}) {
  const calls = [];
  const tenantRow = tenant && { ...tenant, included_units: includedUnits ?? tenant.included_units ?? null };
  return { calls, prepare(sql) { return { bind(...args) { return {
    async first() {
      calls.push({ sql, args });
      if (sql.includes("FROM api_keys k LEFT JOIN usage_events")) return apiKeyUsage;
      if (sql.includes("SELECT id,occurred_at FROM usage_events") && sql.includes("api_key_id=?") && sql.includes("AND id=? LIMIT 1")) return apiKeyUsageCursor;
      if (sql.includes("SELECT id,occurred_at FROM usage_events")) return cursor;
      if (sql.includes("SELECT id,units")) return existing;
      if (sql.includes("SELECT id,status FROM tenants")) return tenantRow && { id: "tenant-1", status: tenantRow.status };
      if (sql.includes("SUM(u.units)")) return tenantRow && { plan_code: tenantRow.plan_code, included_units: tenantRow.included_units, used };
      if (sql.includes("FROM tenants t LEFT JOIN plan_catalog")) return tenantRow;
      return null;
    },
    async all() { calls.push({ sql, args }); return { results: events }; },
    async run() { calls.push({ sql, args }); return { meta: { changes } }; },
  }; } }; } };
}
test("usage summary is tenant-scoped and reports plan remaining", async () => {
  const db = fakeDb({ used: 125 });
  const summary = await getUsageSummary(db, "tenant-1", 1764547200);
  assert.equal(summary.limit, PLAN_LIMITS.free);
  assert.equal(summary.used, 125);
  assert.equal(summary.remaining, 875);
  const query = db.calls[0];
  assert.match(query.sql, /WHERE t.id=\?/);
  assert.equal(query.args[1], "tenant-1");
});
test("usage recording enforces the plan quota in the insert statement", async () => {
  const db = fakeDb({ used: 0 });
  const result = await recordUsage(db, { tenantId: "tenant-1", requestId: "req-1", eventType: "message.accepted", units: 2 }, 1764547200);
  const insert = db.calls.find((x) => x.sql?.startsWith("INSERT INTO usage_events"));
  assert.match(insert.sql, /SUM\(units\)/);
  assert.match(insert.sql, /ON CONFLICT\(tenant_id,request_id\) DO NOTHING/);
  assert.equal(result.accepted, true);
});
test("usage event types and units are bounded", async () => {
  await assert.rejects(() => recordUsage(fakeDb(), { tenantId: "t", requestId: "r", eventType: "unknown" }), /unsupported/);
  await assert.rejects(() => recordUsage(fakeDb(), { tenantId: "t", requestId: "r", eventType: "task.completed", units: 0 }), /units/);
});
test("usage read route enforces usage scope before database access", async () => {
  const db = fakeDb();
  const response = await handleUsageRequest(new Request("https://hub/v1/usage"), db, { tenantId: "tenant-1", scopes: [] });
  assert.equal(response.status, 403);
  assert.equal(db.calls.length, 0);
});

test("same usage request id with changed units is rejected", async () => {
  const existing = { id: "usage-1", units: 1, event_type: "message.accepted", api_key_id: null, agent_id: null };
  const db = fakeDb({ existing, used: 1 });
  await assert.rejects(
    () => recordUsage(db, { tenantId: "tenant-1", requestId: "req-1", eventType: "message.accepted", units: 2 }, 1764547200),
    (error) => error.code === "idempotency_conflict"
  );
});

test("usage reservation accepts task submission events and returns a quota-guarded batch statement", async () => {
  let selected;
  const db = { prepare(sql) { return { sql, bind(...args) { return {
    sql, args,
    async first() { selected = { sql, args }; return { plan_code: "free" }; },
  }; } }; } };
  const reservation = await prepareUsageReservation(db, {
    tenantId: "tenant-1", apiKeyId: "key-1", agentId: "agent-1",
    eventType: "task.submitted", requestId: "task:" + "x".repeat(128), units: 1,
  }, 1764547200);
  assert.match(selected.sql, /status='active'/);
  assert.equal(reservation.limit, PLAN_LIMITS.free);
  assert.equal(reservation.requestId.length, 133);
  assert.match(reservation.statement.sql, /SUM\(units\)/);
  assert.match(reservation.statement.sql, /ON CONFLICT\(tenant_id,request_id\) DO NOTHING/);
});

test("usage event history is tenant-scoped, filtered and cursor-paginated", async () => {
  const events = [
    { id: "event-1", event_type: "message.accepted", units: 2, agent_id: "agent-1", occurred_at: 1764547201 },
    { id: "event-2", event_type: "message.accepted", units: 3, agent_id: "agent-2", occurred_at: 1764547202 },
  ];
  const db = fakeDb({ events });
  const result = await listUsageEvents(db, "tenant-1", {
    since: 1764547200, until: 1764547300, eventType: "message.accepted", limit: 1,
  }, 1764547200);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].units, 2);
  assert.equal(result.nextCursor, "event-1");
  assert.match(db.calls[0].sql, /WHERE tenant_id=\? AND occurred_at>=\? AND occurred_at<\?/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 1764547200, 1764547300, "message.accepted", "message.accepted", "", "", "", "", 2]);
  await assert.rejects(() => listUsageEvents(db, "tenant-1", { since: 100, until: 100 }), /time range is invalid/);
  await assert.rejects(() => listUsageEvents(db, "tenant-1", { since: 1, until: 40000000 }), /366 days/);
});

test("usage event history route enforces scope before DB and rejects invalid filters", async () => {
  const db = fakeDb({ events: [{ id: "event-1", event_type: "task.submitted", units: 1, agent_id: null, occurred_at: 1764547201 }] });
  const denied = await handleUsageRequest(new Request("https://hub/v1/usage/events"), db, { tenantId: "tenant-1", scopes: [] });
  assert.equal(denied.status, 403);
  assert.equal(db.calls.length, 0);

  const response = await handleUsageRequest(new Request("https://hub/v1/usage/events?eventType=task.submitted&limit=10"), db, {
    tenantId: "tenant-1", scopes: ["usage:read"],
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).items[0].eventType, "task.submitted");
  const invalid = await handleUsageRequest(new Request("https://hub/v1/usage/events?tenantId=tenant-2"), db, {
    tenantId: "tenant-1", scopes: ["usage:read"],
  });
  assert.equal(invalid.status, 400);
  const badType = await handleUsageRequest(new Request("https://hub/v1/usage/events?eventType=unknown"), db, {
    tenantId: "tenant-1", scopes: ["usage:read"],
  });
  assert.equal(badType.status, 400);
});

test("usage summary and atomic reservations use the active plan catalog allowance", async () => {
  const summaryDb = fakeDb({
    tenant: { plan_code: "pro", status: "active" },
    includedUnits: 2500,
    used: 2400,
  });
  const summary = await getUsageSummary(summaryDb, "tenant-1", 1764547200);
  assert.equal(summary.limit, 2500);
  assert.equal(summary.remaining, 100);
  assert.equal(summary.exceeded, false);
  assert.match(summaryDb.calls[0].sql, /LEFT JOIN plan_catalog p ON p\.plan_code=t\.plan_code AND p\.active=1/);

  const reservationDb = fakeDb({
    tenant: { plan_code: "pro", status: "active" },
    includedUnits: 7,
  });
  await recordUsage(reservationDb, {
    tenantId: "tenant-1", requestId: "catalog-limit", eventType: "task.submitted", units: 1,
  }, 1764547200);
  const insert = reservationDb.calls.find((call) => call.sql.startsWith("INSERT INTO usage_events"));
  assert.equal(insert.args.at(-1), 7);
});


test("usage event history filters by Agent within tenant and time window", async () => {
  const db = fakeDb({ events: [{ id: "event-1", event_type: "task.completed", units: 4, agent_id: "agent-1", occurred_at: 1764547201 }] });
  const result = await listUsageEvents(db, "tenant-1", {
    since: 1764547200, until: 1764547300, eventType: "task.completed", agentId: "agent-1", limit: 5,
  }, 1764547200);
  assert.equal(result.items[0].agentId, "agent-1");
  assert.match(db.calls[0].sql, /tenant_id=\? AND occurred_at>=\? AND occurred_at<\?.*agent_id=\?/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 1764547200, 1764547300, "task.completed", "task.completed", "agent-1", "agent-1", "", "", 6]);
  await assert.rejects(() => listUsageEvents(db, "tenant-1", {
    since: 1764547200, until: 1764547300, agentId: "bad id",
  }), /agentId is invalid/);
});

test("usage event HTTP validates Agent filters before database access", async () => {
  const db = fakeDb();
  const identity = { tenantId: "tenant-1", scopes: ["usage:read"] };
  for (const query of ["?agentId=", "?agentId=agent-1&agentId=agent-2", "?apiKeyId=", "?apiKeyId=bad%20id", "?unknown=1"]) {
    const response = await handleUsageRequest(new Request("https://hub/v1/usage/events" + query), db, identity);
    assert.equal(response.status, 400, query);
  }
  assert.equal(db.calls.length, 0);
  const response = await handleUsageRequest(new Request("https://hub/v1/usage/events?agentId=agent-1"), db, identity);
  assert.equal(response.status, 200);
  assert.deepEqual(db.calls[0].args.slice(-3), ["", "", 51]);
});


test("usage event cursor is bound to tenant, time window, event type and Agent", async () => {
  const cursor = { id: "event-1", occurred_at: 1764547201 };
  const events = [{ id: "event-2", event_type: "task.completed", units: 3, agent_id: "agent-1", occurred_at: 1764547202 }];
  const db = fakeDb({ cursor, events });
  const result = await listUsageEvents(db, "tenant-1", {
    since: 1764547200, until: 1764547300, after: "event-1",
    eventType: "task.completed", agentId: "agent-1", limit: 1,
  }, 1764547200);
  assert.equal(result.items[0].id, "event-2");
  assert.equal(db.calls.length, 2);
  assert.ok(db.calls[0].sql.includes("WHERE tenant_id=? AND id=? AND occurred_at>=? AND occurred_at<?"));
  assert.ok(db.calls[0].sql.includes("event_type=?"));
  assert.ok(db.calls[0].sql.includes("agent_id=?"));
  assert.deepEqual(db.calls[0].args, ["tenant-1", "event-1", 1764547200, 1764547300,
    "task.completed", "task.completed", "agent-1", "agent-1", "", ""]);
  assert.ok(db.calls[1].sql.includes("occurred_at>? OR (occurred_at=? AND id>?)"));
  assert.ok(db.calls[1].sql.includes("ORDER BY occurred_at ASC,id ASC"));
  assert.deepEqual(db.calls[1].args, ["tenant-1", 1764547200, 1764547300,
    "task.completed", "task.completed", "agent-1", "agent-1", "", "",
    1764547201, 1764547201, "event-1", 2]);
});

test("usage event cursor mismatch fails before page query", async () => {
  const db = fakeDb({ cursor: null });
  await assert.rejects(() => listUsageEvents(db, "tenant-1", {
    since: 1764547200, until: 1764547300, after: "event-foreign",
    eventType: "task.completed", agentId: "agent-1",
  }, 1764547200), /cursor is invalid/);
  assert.equal(db.calls.length, 1);
  assert.deepEqual(db.calls[0].args, ["tenant-1", "event-foreign", 1764547200, 1764547300,
    "task.completed", "task.completed", "agent-1", "agent-1", "", ""]);
});


test("usage event history filters by API key and binds it to cursor and page SQL", async () => {
  const cursor = { id: "event-1", occurred_at: 1764547201 };
  const events = [{ id: "event-2", event_type: "task.completed", units: 3, agent_id: "agent-1", api_key_id: "key-1", occurred_at: 1764547202 }];
  const db = fakeDb({ cursor, events });
  const result = await listUsageEvents(db, "tenant-1", {
    since: 1764547200, until: 1764547300, after: "event-1",
    eventType: "task.completed", agentId: "agent-1", apiKeyId: "key-1", limit: 1,
  }, 1764547200);
  assert.equal(result.items[0].apiKeyId, "key-1");
  assert.ok(db.calls[0].sql.includes("api_key_id=?"));
  assert.deepEqual(db.calls[0].args, ["tenant-1", "event-1", 1764547200, 1764547300,
    "task.completed", "task.completed", "agent-1", "agent-1", "key-1", "key-1"]);
  assert.ok(db.calls[1].sql.includes("api_key_id=?"));
  assert.deepEqual(db.calls[1].args, ["tenant-1", 1764547200, 1764547300,
    "task.completed", "task.completed", "agent-1", "agent-1", "key-1", "key-1",
    1764547201, 1764547201, "event-1", 2]);
});

test("usage API-key filter rejects malformed IDs before database access", async () => {
  const db = fakeDb();
  await assert.rejects(() => listUsageEvents(db, "tenant-1", {
    since: 1764547200, until: 1764547300, apiKeyId: "bad id",
  }), /apiKeyId is invalid/);
  assert.equal(db.calls.length, 0);
});

test("usage event HTTP rejects empty and malformed API-key filters before DB", async () => {
  const db = fakeDb();
  const identity = { tenantId: "tenant-1", scopes: ["usage:read"] };
  for (const query of ["?apiKeyId=", "?apiKeyId=bad%20id", "?apiKeyId=key-1&apiKeyId=key-2"]) {
    const response = await handleUsageRequest(new Request("https://hub/v1/usage/events" + query), db, identity);
    assert.equal(response.status, 400, query);
  }
  assert.equal(db.calls.length, 0);
});


test("usage event first page includes the filtered API key identifier in its safe projection", async () => {
  const db = fakeDb({ events: [{
    id: "event-key-1", event_type: "task.completed", units: 1,
    agent_id: "agent-1", api_key_id: "key-1", occurred_at: 1764547201,
  }] });
  const result = await listUsageEvents(db, "tenant-1", {
    since: 1764547200, until: 1764547300, apiKeyId: "key-1",
  }, 1764547200);
  assert.equal(result.items[0].apiKeyId, "key-1");
  assert.match(db.calls[0].sql, /SELECT id,event_type,units,agent_id,api_key_id,occurred_at FROM usage_events/);
});

test("API key usage summary is tenant-bound, aggregates revoked-key history and returns no credentials",async()=>{
 const db=fakeDb({apiKeyUsage:{id:"key-1",label:"Worker",key_prefix:"a2a_live_abc",status:"revoked",expires_at:1764547200,event_count:3,used:27,first_event_at:1764547201,last_event_at:1764547299}});
 const out=await getApiKeyUsageSummary(db,"tenant-1","key-1",{since:1764547200,until:1764547300,now:1764547200});
 assert.deepEqual(out,{apiKey:{id:"key-1",label:"Worker",prefix:"a2a_live_abc",status:"revoked",expiresAt:1764547200},period:{since:1764547200,until:1764547300},usage:{eventCount:3,units:27,firstEventAt:1764547201,lastEventAt:1764547299}});
 assert.match(db.calls[0].sql,/u\.tenant_id=k\.tenant_id AND u\.api_key_id=k\.id/);
 assert.match(db.calls[0].sql,/WHERE k\.tenant_id=\? AND k\.id=\?/);
 assert.deepEqual(db.calls[0].args,[1764547200,1764547300,"tenant-1","key-1"]);
 assert.doesNotMatch(JSON.stringify(out),/key_hash|secret|credential/i);
});
test("API key usage summary requires both read scopes and rejects invalid ranges before DB",async()=>{
 const db=fakeDb();
 const url="https://hub/v1/api-keys/key-1/usage";
 const noUsage=await handleApiKeyUsageRequest(new Request(url),db,{tenantId:"tenant-1",scopes:["keys:read"]},"key-1");
 assert.equal(noUsage.status,403);
 const noKey=await handleApiKeyUsageRequest(new Request(url),db,{tenantId:"tenant-1",scopes:["usage:read"]},"key-1");
 assert.equal(noKey.status,403);
 const invalid=await handleApiKeyUsageRequest(new Request(url+"?since=200&until=100"),db,{tenantId:"tenant-1",scopes:["keys:read","usage:read"]},"key-1");
 assert.equal(invalid.status,400);
 assert.equal(db.calls.length,0);
});
test("API key usage summary HTTP returns 404 for foreign or missing key and rejects unknown query parameters",async()=>{
 const db=fakeDb({apiKeyUsage:null});
 const identity={tenantId:"tenant-1",scopes:["keys:read","usage:read"]};
 const missing=await handleApiKeyUsageRequest(new Request("https://hub/v1/api-keys/key-foreign/usage"),db,identity,"key-foreign");
 assert.equal(missing.status,404);
 const unknown=await handleApiKeyUsageRequest(new Request("https://hub/v1/api-keys/key-1/usage?agentId=agent-1"),db,identity,"key-1");
 assert.equal(unknown.status,400);
 assert.equal(db.calls.length,1);
});

test("API key usage event history uses tenant-key-time-bound stable keyset pagination",async()=>{
 const db=fakeDb({apiKeyUsageCursor:{id:"event-b",occurred_at:123},events:[
  {id:"event-c",event_type:"task.completed",units:3,agent_id:"agent-1",api_key_id:"key-1",occurred_at:123},
  {id:"event-d",event_type:"task.completed",units:2,agent_id:"agent-1",api_key_id:"key-1",occurred_at:124},
 ]});
 const out=await listApiKeyUsageEvents(db,"tenant-1","key-1",{since:100,until:200,after:"event-b",limit:2,now:100});
 assert.equal(out.items[0].id,"event-c");
 assert.equal(out.items[0].apiKeyId,"key-1");
 assert.ok(db.calls[0].sql.includes("WHERE tenant_id=? AND api_key_id=? AND occurred_at>=? AND occurred_at<? AND id=?"));
 assert.deepEqual(db.calls[0].args,["tenant-1","key-1",100,200,"event-b"]);
 assert.ok(db.calls[1].sql.includes("occurred_at>? OR (occurred_at=? AND id>?)"));
 assert.ok(db.calls[1].sql.includes("ORDER BY occurred_at ASC,id ASC"));
 assert.deepEqual(db.calls[1].args,["tenant-1","key-1",100,200,123,123,"event-b",3]);
});
test("API key usage event HTTP enforces both scopes and rejects invalid cursors before page access",async()=>{
 const db=fakeDb({apiKeyUsageCursor:null});
 const url="https://hub/v1/api-keys/key-1/usage/events?after=event-foreign";
 const denied=await handleApiKeyUsageEventsRequest(new Request(url),db,{tenantId:"tenant-1",scopes:["keys:read"]},"key-1");
 assert.equal(denied.status,403);
 const invalid=await handleApiKeyUsageEventsRequest(new Request(url),db,{tenantId:"tenant-1",scopes:["keys:read","usage:read"]},"key-1");
 assert.equal(invalid.status,400);
 assert.equal(db.calls.length,1);
});


test("tenant usage CSV export is bounded, tenant-scoped and spreadsheet-safe",async()=>{
 const db=fakeDb({events:[{id:"=formula",event_type:"task.completed",units:3,agent_id:"agent-1",api_key_id:null,occurred_at:150}]});
 const response=await exportUsageEventsCsv(db,"tenant-1",{since:100,until:200,limit:10,now:100});
 assert.equal(response.status,200);
 assert.match(response.headers.get("content-type"),/text\/csv/);
 assert.match(response.headers.get("content-disposition"),/usage-events\.csv/);
 const body=await response.text();
 assert.ok(body.startsWith("id,event_type,units,agent_id,api_key_id,occurred_at\r\n"));
 assert.ok(body.includes("'=formula"));
 assert.ok(body.endsWith("\r\n"));
 assert.match(db.calls[0].sql,/WHERE tenant_id=\? AND occurred_at>=\? AND occurred_at<\? AND \(\?='' OR event_type=\?\) AND \(\?='' OR agent_id=\?\) AND \(\?='' OR api_key_id=\?\) ORDER BY occurred_at ASC,id ASC LIMIT \?/);
 assert.deepEqual(db.calls[0].args,["tenant-1",100,200,"","","","","","",10]);
 await assert.rejects(()=>exportUsageEventsCsv(fakeDb(),"tenant-1",{since:100,until:200,limit:5001}),/1-5000/);
});

test("tenant usage CSV HTTP export is scope-first and rejects invalid query parameters before DB",async()=>{
 const identity={tenantId:"tenant-1",scopes:["usage:read"]};
 const deniedDb=fakeDb();
 const denied=await handleUsageRequest(new Request("https://hub/v1/usage/export.csv?since=100&until=200"),deniedDb,{tenantId:"tenant-1",scopes:[]});
 assert.equal(denied.status,403);
 assert.equal(deniedDb.calls.length,0);
 const db=fakeDb({events:[]});
 const ok=await handleUsageRequest(new Request("https://hub/v1/usage/export.csv?since=100&until=200&limit=10"),db,identity);
 assert.equal(ok.status,200);
 assert.match(ok.headers.get("content-type"),/text\/csv/);
 for(const query of ["since=","since=1&since=2","unknown=1","limit=5001","since=abc"]){
  const invalidDb=fakeDb();
  const response=await handleUsageRequest(new Request("https://hub/v1/usage/export.csv?"+query),invalidDb,identity);
  assert.equal(response.status,400,query);
  assert.equal(invalidDb.calls.length,0,query);
 }
});


test("tenant CSV export neutralizes real spreadsheet control prefixes and emits RFC 4180 CRLF", async () => {
  const db = fakeDb({ events: [
    { id: "\t=SUM(A1:A2)", event_type: "task.completed", units: 1, agent_id: "agent-1", api_key_id: null, occurred_at: 150 },
    { id: "  =1+1", event_type: "task.completed", units: 1, agent_id: "agent-1", api_key_id: null, occurred_at: 151 },
    { id: "\r@cmd", event_type: "task.completed", units: 1, agent_id: "agent-1", api_key_id: null, occurred_at: 152 },
  ] });
  const response = await exportUsageEventsCsv(db, "tenant-1", { since: 100, until: 200, now: 100 });
  const body = await response.text();
  assert.ok(body.includes("'\t=SUM(A1:A2)"));
  assert.ok(body.includes("'  =1+1"));
  assert.ok(body.includes("'\r@cmd"));
  assert.ok(body.includes("\r\n"));
  assert.ok(!body.includes("\\r\\n"));
  assert.equal((body.match(/\r\n/g) || []).length, 4);
});

test("tenant CSV export applies event type, Agent and API-key filters in tenant-bound SQL", async () => {
  const db = fakeDb({ events: [] });
  await exportUsageEventsCsv(db, "tenant-1", {
    since: 100, until: 200, eventType: "task.completed", agentId: "agent-1", apiKeyId: "key-1", limit: 25, now: 100,
  });
  assert.match(db.calls[0].sql, /WHERE tenant_id=\? AND occurred_at>=\? AND occurred_at<\? AND \(\?='' OR event_type=\?\) AND \(\?='' OR agent_id=\?\) AND \(\?='' OR api_key_id=\?\)/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 200, "task.completed", "task.completed", "agent-1", "agent-1", "key-1", "key-1", 25]);
});

test("tenant CSV export HTTP accepts supported filters and rejects malformed filters before DB", async () => {
  const identity = { tenantId: "tenant-1", scopes: ["usage:read"] };
  const db = fakeDb({ events: [] });
  const response = await handleUsageRequest(new Request("https://hub/v1/usage/export.csv?since=100&until=200&eventType=task.completed&agentId=agent-1&apiKeyId=key-1"), db, identity);
  assert.equal(response.status, 200);
  assert.deepEqual(db.calls[0].args.slice(3, 9), ["task.completed", "task.completed", "agent-1", "agent-1", "key-1", "key-1"]);
  for (const query of ["eventType=unknown", "agentId=bad%20id", "apiKeyId=bad%20id", "eventType=task.completed&eventType=task.submitted"]) {
    const invalidDb = fakeDb();
    const invalid = await handleUsageRequest(new Request("https://hub/v1/usage/export.csv?" + query), invalidDb, identity);
    assert.equal(invalid.status, 400, query);
    assert.equal(invalidDb.calls.length, 0, query);
  }
});
