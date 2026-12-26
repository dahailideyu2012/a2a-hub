import test from "node:test";
import assert from "node:assert/strict";
import { getUsageSummary, recordUsage, prepareUsageReservation, handleUsageRequest, listUsageEvents, getAgentUsageSummary, handleAgentUsageRequest, listAgentUsageEvents, handleAgentUsageEventsRequest, getUsageDailySeries, getAgentUsageDailySeries, handleAgentUsageDailyRequest, getApiKeyUsageDailySeries, handleApiKeyUsageDailyRequest, getApiKeyUsageSummary, handleApiKeyUsageSummaryRequest, listApiKeyUsageEvents, getApiKeyUsageEvent, handleApiKeyUsageEventDetailRequest, handleApiKeyUsageEventsRequest, getUsageDailySummary, getUsageEventTypeSummary, getUsageHourlySummary, getUsageAgentSummary, getUsageApiKeySummary, PLAN_LIMITS } from "./usage-metering.js";

function fakeDb({ tenant = { plan_code: "free", status: "active" }, includedUnits, existing = null, used = 0, changes = 1, events = [], agentUsage = null, agentUsageCursor = null, apiKeyUsageEvent = null } = {}) {
  const calls = [];
  const tenantRow = tenant && { ...tenant, included_units: includedUnits ?? tenant.included_units ?? null };
  return { calls, prepare(sql) { return { bind(...args) { return {
    async first() {
      calls.push({ sql, args });
      if (sql.includes("SELECT id,occurred_at FROM usage_events") && sql.includes("agent_id=?") && sql.includes("AND id=? LIMIT 1")) return agentUsageCursor;
      if (sql.includes("FROM api_keys k INNER JOIN usage_events u") && sql.includes("u.id=?")) return apiKeyUsageEvent;
      if (sql.includes("FROM agents a LEFT JOIN usage_events")) return agentUsage;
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
  assert.deepEqual(db.calls[0].args, ["tenant-1", 1764547200, 1764547300, "", "message.accepted", "message.accepted", 2]);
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

test("Agent usage summary is tenant-bound and retains history for disabled Agents",async()=>{
 const db=fakeDb({agentUsage:{id:"agent-1",external_id:"external-1",display_name:"Worker",protocol:"a2a",status:"disabled",event_count:4,used:42,first_event_at:1764547201,last_event_at:1764547299}});
 const out=await getAgentUsageSummary(db,"tenant-1","agent-1",{since:1764547200,until:1764547300,now:1764547200});
 assert.deepEqual(out,{agent:{id:"agent-1",externalId:"external-1",name:"Worker",protocol:"a2a",status:"disabled"},period:{since:1764547200,until:1764547300},usage:{eventCount:4,units:42,firstEventAt:1764547201,lastEventAt:1764547299}});
 assert.match(db.calls[0].sql,/u\.tenant_id=a\.tenant_id AND u\.agent_id=a\.id/);
 assert.match(db.calls[0].sql,/WHERE a\.tenant_id=\? AND a\.id=\?/);
 assert.deepEqual(db.calls[0].args,[1764547200,1764547300,"tenant-1","agent-1"]);
});
test("Agent usage summary requires agents:read and usage:read and validates query before DB",async()=>{
 const db=fakeDb();
 const url="https://hub/v1/agents/agent-1/usage";
 const denied=await handleAgentUsageRequest(new Request(url),db,{tenantId:"tenant-1",scopes:["agents:read"]},"agent-1");
 assert.equal(denied.status,403);
 const invalid=await handleAgentUsageRequest(new Request(url+"?until="),db,{tenantId:"tenant-1",scopes:["agents:read","usage:read"]},"agent-1");
 assert.equal(invalid.status,400);
 assert.equal(db.calls.length,0);
});
test("Agent usage summary returns 404 for foreign or missing Agents",async()=>{
 const db=fakeDb({agentUsage:null});
 const response=await handleAgentUsageRequest(new Request("https://hub/v1/agents/foreign/usage"),db,{tenantId:"tenant-1",scopes:["agents:read","usage:read"]},"foreign");
 assert.equal(response.status,404);
 assert.equal(db.calls.length,1);
});

test("Agent usage event history uses tenant-Agent-time-bound stable keyset pagination",async()=>{
 const db=fakeDb({agentUsageCursor:{id:"event-b",occurred_at:123},events:[
  {id:"event-c",event_type:"task.completed",units:3,agent_id:"agent-1",api_key_id:"key-1",occurred_at:123},
  {id:"event-d",event_type:"task.completed",units:2,agent_id:"agent-1",api_key_id:"key-1",occurred_at:124},
 ]});
 const out=await listAgentUsageEvents(db,"tenant-1","agent-1",{since:100,until:200,after:"event-b",limit:2,now:100});
 assert.equal(out.items[0].id,"event-c");
 assert.equal(out.items[0].agentId,"agent-1");
 assert.ok(db.calls[0].sql.includes("WHERE tenant_id=? AND agent_id=? AND occurred_at>=? AND occurred_at<? AND id=?"));
 assert.deepEqual(db.calls[0].args,["tenant-1","agent-1",100,200,"event-b"]);
 assert.ok(db.calls[1].sql.includes("occurred_at>? OR (occurred_at=? AND id>?)"));
 assert.ok(db.calls[1].sql.includes("ORDER BY occurred_at ASC,id ASC"));
 assert.deepEqual(db.calls[1].args,["tenant-1","agent-1",100,200,123,123,"event-b",3]);
});
test("Agent usage event HTTP enforces both scopes and rejects invalid cursors before page access",async()=>{
 const db=fakeDb({agentUsageCursor:null});
 const url="https://hub/v1/agents/agent-1/usage/events?after=event-foreign";
 const denied=await handleAgentUsageEventsRequest(new Request(url),db,{tenantId:"tenant-1",scopes:["agents:read"]},"agent-1");
 assert.equal(denied.status,403);
 const invalid=await handleAgentUsageEventsRequest(new Request(url),db,{tenantId:"tenant-1",scopes:["agents:read","usage:read"]},"agent-1");
 assert.equal(invalid.status,400);
 assert.equal(db.calls.length,1);
});

test("tenant daily usage series is tenant-bound, UTC-bucketed and event-type filtered", async () => {
  const db = fakeDb({ events: [
    { day: "2026-12-01", event_count: 2, units: 5 },
    { day: "2026-12-02", event_count: 1, units: 3 },
  ] });
  const result = await getUsageDailySeries(db, "tenant-1", { since: 1764547200, until: 1764806400, eventType: "task.completed" }, 1764547200);
  assert.deepEqual(result.days, [
    { date: "2026-12-01", eventCount: 2, units: 5 },
    { date: "2026-12-02", eventCount: 1, units: 3 },
  ]);
  assert.match(db.calls[0].sql, /tenant_id=\? AND occurred_at>=\? AND occurred_at<\?/);
  assert.match(db.calls[0].sql, /strftime\('%Y-%m-%d', occurred_at, 'unixepoch'\)/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 1764547200, 1764806400, "task.completed", "task.completed"]);
  await assert.rejects(() => getUsageDailySeries(db, "tenant-1", { since: 1, until: 40000000 }), /366 days/);
});

test("tenant daily usage HTTP route checks scope and rejects malformed query before DB", async () => {
  const db = fakeDb();
  const denied = await handleUsageRequest(new Request("https://hub/v1/usage/daily"), db, { tenantId: "tenant-1", scopes: [] });
  assert.equal(denied.status, 403);
  assert.equal(db.calls.length, 0);
  const invalid = await handleUsageRequest(new Request("https://hub/v1/usage/daily?since=&since=2"), db, { tenantId: "tenant-1", scopes: ["usage:read"] });
  assert.equal(invalid.status, 400);
  assert.equal(db.calls.length, 0);
});

test("Agent daily usage series binds tenant and Agent on every UTC bucket query", async () => {
 const db=fakeDb({events:[{day:"2026-12-01",event_count:3,units:8}]});
 const out=await getAgentUsageDailySeries(db,"tenant-1","agent-1",{since:1764547200,until:1764806400,eventType:"task.completed"},1764547200);
 assert.equal(out.agentId,"agent-1");
 assert.deepEqual(out.days,[{date:"2026-12-01",eventCount:3,units:8}]);
 assert.match(db.calls[0].sql,/u\.tenant_id=\? AND u\.agent_id=\?/);
 assert.match(db.calls[0].sql,/a\.tenant_id=u\.tenant_id/);
 assert.deepEqual(db.calls[0].args,["tenant-1","agent-1",1764547200,1764806400,"task.completed","task.completed"]);
});

test("Agent daily usage route requires both scopes and validates before DB",async()=>{
 const db=fakeDb();
 const url="https://hub/v1/agents/agent-1/usage/daily?since=1&until=2";
 const denied=await handleAgentUsageDailyRequest(new Request(url),db,{tenantId:"tenant-1",scopes:["agents:read"]},"agent-1");
 assert.equal(denied.status,403);
 const invalid=await handleAgentUsageDailyRequest(new Request(url+"&extra=x"),db,{tenantId:"tenant-1",scopes:["agents:read","usage:read"]},"agent-1");
 assert.equal(invalid.status,400);
 assert.equal(db.calls.length,0);
});

test("API key daily usage series retains revoked-key history with tenant-bound joins",async()=>{
 const db=fakeDb({events:[{day:"2026-12-01",event_count:4,units:12}]});
 const out=await getApiKeyUsageDailySeries(db,"tenant-1","key-1",{since:1764547200,until:1764806400,eventType:"task.completed"},1764547200);
 assert.equal(out.apiKeyId,"key-1");
 assert.deepEqual(out.days,[{date:"2026-12-01",eventCount:4,units:12}]);
 assert.match(db.calls[0].sql,/u\.tenant_id=k\.tenant_id AND u\.api_key_id=k\.id/);
 assert.match(db.calls[0].sql,/WHERE k\.tenant_id=\? AND k\.id=\?/);
 assert.deepEqual(db.calls[0].args,["tenant-1","key-1",1764547200,1764806400,"task.completed","task.completed"]);
});

test("API key daily usage route requires both scopes and validates before DB",async()=>{
 const db=fakeDb();
 const url="https://hub/v1/api-keys/key-1/usage/daily?since=1&until=2";
 const denied=await handleApiKeyUsageDailyRequest(new Request(url),db,{tenantId:"tenant-1",scopes:["keys:read"]},"key-1");
 assert.equal(denied.status,403);
 const invalid=await handleApiKeyUsageDailyRequest(new Request(url+"&unknown=x"),db,{tenantId:"tenant-1",scopes:["keys:read","usage:read"]},"key-1");
 assert.equal(invalid.status,400);
 assert.equal(db.calls.length,0);
});

test("API key usage summary aggregates tenant-bound history by event type", async () => {
  const calls = [];
  const db = { prepare(sql) { return { bind(...args) { return {
    async first() { calls.push({ sql, args }); return { id: "key-1", event_count: 3, units: 11, first_event_at: 100, last_event_at: 190 }; },
    async all() { calls.push({ sql, args }); return { results: [
      { event_type: "message.accepted", event_count: 2, units: 7 },
      { event_type: "task.completed", event_count: 1, units: 4 },
    ] }; },
  }; } }; } };
  const result = await getApiKeyUsageSummary(db, "tenant-1", "key-1", { since: 100, until: 200, now: 150 });
  assert.deepEqual(result, {
    apiKeyId: "key-1", period: { since: 100, until: 200 },
    usage: { eventCount: 3, units: 11, firstEventAt: 100, lastEventAt: 190 },
    byEventType: [
      { eventType: "message.accepted", eventCount: 2, units: 7 },
      { eventType: "task.completed", eventCount: 1, units: 4 },
    ],
  });
  assert.ok(calls[0].sql.includes("u.tenant_id=k.tenant_id AND u.api_key_id=k.id"));
  assert.ok(calls[0].sql.includes("WHERE k.tenant_id=? AND k.id=?"));
  assert.deepEqual(calls[0].args, [100, 200, "tenant-1", "key-1"]);
  assert.ok(calls[1].sql.includes("GROUP BY u.event_type ORDER BY u.event_type ASC"));
  assert.deepEqual(calls[1].args, ["tenant-1", "key-1", 100, 200]);
  await assert.rejects(() => getApiKeyUsageSummary(db, "tenant-1", "key-1", { since: 1, until: 40000000 }), /366 days/);
});

test("API key usage summary route enforces both scopes before DB and validates query", async () => {
  let calls = 0;
  const db = { prepare() { calls += 1; return { bind() { return { async first() { return null; }, async all() { return { results: [] }; } }; } }; } };
  const url = "https://hub/v1/api-keys/key-1/usage/summary";
  const denied = await handleApiKeyUsageSummaryRequest(new Request(url), db, { tenantId: "tenant-1", scopes: ["keys:read"] }, "key-1");
  assert.equal(denied.status, 403);
  const invalid = await handleApiKeyUsageSummaryRequest(new Request(url + "?since=1&since=2"), db, { tenantId: "tenant-1", scopes: ["keys:read", "usage:read"] }, "key-1");
  assert.equal(invalid.status, 400);
  assert.equal(calls, 0);
  const missing = await handleApiKeyUsageSummaryRequest(new Request(url), db, { tenantId: "tenant-1", scopes: ["keys:read", "usage:read"] }, "key-1");
  assert.equal(missing.status, 404);
  assert.equal(calls, 1);
});


test("API-key usage events are tenant/key/time bound with stable cursor pagination", async () => {
 const calls=[];
 const db={prepare(sql){return{bind(...args){return{
  async first(){calls.push({sql,args});return calls.length===1?{id:"key-1"}:{id:"evt-b",occurred_at:123};},
  async all(){calls.push({sql,args});return{results:[{id:"evt-c",event_type:"task.completed",units:3,agent_id:"agent-1",occurred_at:123},{id:"evt-d",event_type:"task.completed",units:2,agent_id:"agent-1",occurred_at:124}]};}
 };}};}};
 const out=await listApiKeyUsageEvents(db,"tenant-1","key-1",{since:100,until:200,after:"evt-b",limit:2,eventType:"task.completed",now:100});
 assert.equal(out.items[0].id,"evt-c");
 assert.deepEqual(out.items[0],{id:"evt-c",eventType:"task.completed",units:3,agentId:"agent-1",occurredAt:123});
 assert.match(calls[1].sql,/u\.tenant_id=k\.tenant_id AND u\.api_key_id=k\.id/);
 assert.match(calls[1].sql,/k\.tenant_id=\? AND k\.id=\?/);
 assert.match(calls[2].sql,/occurred_at>\? OR \(u\.occurred_at=\? AND u\.id>\?\)/);
 assert.match(calls[2].sql,/ORDER BY u\.occurred_at ASC,u\.id ASC/);
 assert.deepEqual(calls[2].args,["tenant-1","key-1",100,200,123,123,"evt-b","task.completed","task.completed",3]);
});
test("API-key usage events reject foreign cursors, invalid filters and missing tenant keys", async () => {
 const db={prepare(sql){return{bind(){return{async first(){return sql.includes("SELECT id FROM api_keys")?{id:"key-1"}:null;},async all(){return{results:[]};}};}};}};
 await assert.rejects(()=>listApiKeyUsageEvents(db,"tenant-1","key-1",{since:100,until:200,after:"foreign"}),/cursor is invalid/);
 await assert.rejects(()=>listApiKeyUsageEvents(db,"tenant-1","key-1",{since:1,until:40000000}),/366 days/);
 const missing={prepare(){return{bind(){return{async first(){return null;}};}};}};
 assert.equal(await listApiKeyUsageEvents(missing,"tenant-1","foreign",{since:1,until:2}),null);
});
test("API-key usage event HTTP route enforces both scopes and rejects malformed filters before DB", async () => {
 let calls=0;
 const db={prepare(){calls++;return{bind(){return{async first(){return null;},async all(){return{results:[]};}};}};}};
 const url="https://hub/v1/api-keys/key-1/usage/events?since=1&until=2";
 const denied=await handleApiKeyUsageEventsRequest(new Request(url),db,{tenantId:"tenant-1",scopes:["usage:read"]},"key-1");
 assert.equal(denied.status,403);
 const invalid=await handleApiKeyUsageEventsRequest(new Request(url+"&unknown=x"),db,{tenantId:"tenant-1",scopes:["keys:read","usage:read"]},"key-1");
 assert.equal(invalid.status,400);
 assert.equal(calls,0);
});


test("API-key usage event detail is bound to tenant, API key and event id", async () => {
 const row={id:"evt-1",event_type:"task.completed",units:4,agent_id:"agent-1",occurred_at:123};
 const db=fakeDb({apiKeyUsageEvent:row});
 const event=await getApiKeyUsageEvent(db,"tenant-1","key-1","evt-1");
 assert.deepEqual(event,{id:"evt-1",eventType:"task.completed",units:4,agentId:"agent-1",occurredAt:123});
 assert.equal(db.calls.length,1);
 assert.match(db.calls[0].sql,/u\.tenant_id=k\.tenant_id AND u\.api_key_id=k\.id/);
 assert.match(db.calls[0].sql,/k\.tenant_id=\? AND k\.id=\? AND u\.id=\?/);
 assert.deepEqual(db.calls[0].args,["tenant-1","key-1","evt-1"]);
 assert.equal(await getApiKeyUsageEvent(fakeDb(),"tenant-1","foreign-key","evt-foreign"),null);
});

test("API-key usage event detail HTTP route requires both scopes and hides foreign events", async () => {
 const url="https://hub/v1/api-keys/key-1/usage/events/evt-1";
 const deniedDb=fakeDb({apiKeyUsageEvent:{id:"evt-1"}});
 const denied=await handleApiKeyUsageEventDetailRequest(new Request(url),deniedDb,{tenantId:"tenant-1",scopes:["usage:read"]},"key-1","evt-1");
 assert.equal(denied.status,403);
 assert.equal(deniedDb.calls.length,0);

 const db=fakeDb({apiKeyUsageEvent:{id:"evt-1",event_type:"task.completed",units:4,agent_id:"agent-1",occurred_at:123}});
 const response=await handleApiKeyUsageEventDetailRequest(new Request(url),db,{tenantId:"tenant-1",scopes:["keys:read","usage:read"]},"key-1","evt-1");
 assert.equal(response.status,200);
 assert.deepEqual((await response.json()).event,{id:"evt-1",eventType:"task.completed",units:4,agentId:"agent-1",occurredAt:123});
 assert.deepEqual(db.calls[0].args,["tenant-1","key-1","evt-1"]);

 const invalidDb=fakeDb();
 const invalid=await handleApiKeyUsageEventDetailRequest(new Request(url+"?tenantId=tenant-2"),invalidDb,{tenantId:"tenant-1",scopes:["keys:read","usage:read"]},"key-1","evt-1");
 assert.equal(invalid.status,400);
 assert.equal(invalidDb.calls.length,0);
 const missing=await handleApiKeyUsageEventDetailRequest(new Request(url),fakeDb(),{tenantId:"tenant-1",scopes:["keys:read","usage:read"]},"key-1","evt-1");
 assert.equal(missing.status,404);
});


test("Agent usage event detail is bound to tenant, Agent and event", async () => {
 const calls=[];
 const row={id:"usage-agent-1",event_type:"task.completed",units:9,agent_id:"agent-1",occurred_at:321,api_key_id:"private-key"};
 const db={prepare(sql){return {bind(...args){return {async first(){calls.push({sql,args});return row;}};}};}};
 const {getAgentUsageEvent}=await import("./usage-metering.js");
 const event=await getAgentUsageEvent(db,"tenant-1","agent-1","usage-agent-1");
 assert.deepEqual(event,{id:"usage-agent-1",eventType:"task.completed",units:9,agentId:"agent-1",occurredAt:321});
 assert.deepEqual(calls[0].args,["tenant-1","agent-1","usage-agent-1"]);
 assert.match(calls[0].sql,/u\.tenant_id=a\.tenant_id AND u\.agent_id=a\.id/);
 assert.match(calls[0].sql,/a\.tenant_id=\? AND a\.id=\? AND u\.id=\?/);
 assert.doesNotMatch(JSON.stringify(event),/private-key/);
 const missing={prepare(sql){return {bind(){return {async first(){return null;}};}};}};
 assert.equal(await getAgentUsageEvent(missing,"tenant-1","foreign-agent","foreign-event"),null);
});


test("tenant usage daily summary groups bounded UTC days and event types",async()=>{const db=fakeDb({events:[{day:"2026-12-18",event_type:"task.completed",event_count:3,units:9}]});const result=await getUsageDailySummary(db,"tenant-1",{since:100,until:200});assert.deepEqual(result.days,[{day:"2026-12-18",eventType:"task.completed",eventCount:3,units:9}]);assert.deepEqual(db.calls[0].args,["tenant-1",100,200,"",""]);});
test("tenant usage event type summary aggregates tenant event metadata",async()=>{const db=fakeDb({events:[{event_type:"task.completed",event_count:4,units:12,first_event_at:110,last_event_at:190}]});const result=await getUsageEventTypeSummary(db,"tenant-1",{since:100,until:200});assert.deepEqual(result.groups,[{eventType:"task.completed",eventCount:4,units:12,firstEventAt:110,lastEventAt:190}]);assert.deepEqual(db.calls[0].args,["tenant-1",100,200]);});
test("tenant usage hourly summary enforces a 31-day maximum",async()=>{const db=fakeDb({events:[{hour:"2026-12-18T10:00:00Z",event_type:"task.completed",event_count:2,units:5}]});const result=await getUsageHourlySummary(db,"tenant-1",{since:100,until:200});assert.equal(result.hours[0].hour,"2026-12-18T10:00:00Z");await assert.rejects(()=>getUsageHourlySummary(db,"tenant-1",{since:0,until:32*86400}),/31 days/);assert.equal(db.calls.length,1);});
test("tenant usage agent summary ranks tenant-owned agents with bounded limit",async()=>{const db=fakeDb({events:[{agent_id:"agent-1",display_name:"Worker",protocol:"a2a",event_count:3,units:8,first_event_at:110,last_event_at:190}]});const result=await getUsageAgentSummary(db,"tenant-1",{since:100,until:200,limit:10});assert.equal(result.items[0].agentId,"agent-1");assert.match(db.calls[0].sql,/a\.tenant_id\s*=\s*\?/);assert.deepEqual(db.calls[0].args,["tenant-1",100,200,"","",10]);await assert.rejects(()=>getUsageAgentSummary(db,"tenant-1",{since:100,until:200,limit:51}),/1 and 50/);assert.equal(db.calls.length,1);});
test("tenant usage API-key summary returns safe metadata without credential material",async()=>{const db=fakeDb({events:[{api_key_id:"key-1",label:"CI",key_prefix:"a2a_live",status:"active",event_count:5,units:11,first_event_at:120,last_event_at:190}]});const result=await getUsageApiKeySummary(db,"tenant-1",{since:100,until:200});assert.equal(result.items[0].apiKeyId,"key-1");assert.equal(result.items[0].keyPrefix,"a2a_live");assert.doesNotMatch(db.calls[0].sql,/key_hash|scopes_json/i);assert.deepEqual(db.calls[0].args,["tenant-1",100,200,"","",20]);});

test("usage reservation can be fenced by the exact active task execution lease",async()=>{
 const db={prepare(sql){return {sql,bind(...args){return {sql,args,async first(){return {plan_code:"free",included_units:1000};}};}};}};
 const reservation=await prepareUsageReservation(db,{tenantId:"tenant-1",apiKeyId:null,agentId:"agent-1",eventType:"agent.execution",requestId:"agent-execution:task-1:1",units:1},1764547200,{taskLease:{tenantId:"tenant-1",taskId:"task-1",token:"a".repeat(32),generation:3,now:1764547200}});
 assert.match(reservation.statement.sql,/status='working' AND execution_lease_token=\?/);
 assert.match(reservation.statement.sql,/execution_lease_until>\?/);
 assert.deepEqual(reservation.statement.args.slice(-5),["tenant-1","task-1","a".repeat(32),3,1764547200]);
 await assert.rejects(()=>prepareUsageReservation(db,{tenantId:"tenant-1",eventType:"agent.execution",requestId:"r",units:1},1764547200,{taskLease:{tenantId:"tenant-2",taskId:"task-1",token:"a".repeat(32),generation:3,now:1764547200}}),/tenant does not match/);
});
