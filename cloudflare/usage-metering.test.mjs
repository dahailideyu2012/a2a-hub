import test from "node:test";
import assert from "node:assert/strict";
import { getUsageSummary, recordUsage, prepareUsageReservation, handleUsageRequest, listUsageEvents, getAgentUsageSummary, handleAgentUsageRequest, listAgentUsageEvents, handleAgentUsageEventsRequest, getUsageDailySeries, getAgentUsageDailySeries, handleAgentUsageDailyRequest, getApiKeyUsageDailySeries, handleApiKeyUsageDailyRequest, PLAN_LIMITS } from "./usage-metering.js";

function fakeDb({ tenant = { plan_code: "free", status: "active" }, includedUnits, existing = null, used = 0, changes = 1, events = [], agentUsage = null, agentUsageCursor = null } = {}) {
  const calls = [];
  const tenantRow = tenant && { ...tenant, included_units: includedUnits ?? tenant.included_units ?? null };
  return { calls, prepare(sql) { return { bind(...args) { return {
    async first() {
      calls.push({ sql, args });
      if (sql.includes("SELECT id,occurred_at FROM usage_events") && sql.includes("agent_id=?") && sql.includes("AND id=? LIMIT 1")) return agentUsageCursor;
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
  assert.match(db.calls[0].sql, /ORDER BY occurred_at ASC,id ASC LIMIT \?/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 1764547200, 1764547300, "message.accepted", "message.accepted", 2]);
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
 assert.ok(db.calls[0].sql.includes("WHERE tenant_id=? AND agent_id=? AND occurred_at>=? AND occurred_at<? AND (?='' OR event_type=?) AND id=?"));
 assert.deepEqual(db.calls[0].args,["tenant-1","agent-1",100,200,"","", "event-b"]);
 assert.ok(db.calls[1].sql.includes("occurred_at>? OR (occurred_at=? AND id>?)"));
 assert.ok(db.calls[1].sql.includes("ORDER BY occurred_at ASC,id ASC"));
 assert.deepEqual(db.calls[1].args,["tenant-1","agent-1",100,200,"","",123,123,"event-b",3]);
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

test("Agent usage event type filter binds cursor and page SQL identically",async()=>{
 const db=fakeDb({agentUsageCursor:{id:"event-b",occurred_at:123},events:[
  {id:"event-c",event_type:"task.completed",units:3,agent_id:"agent-1",api_key_id:"key-1",occurred_at:123},
 ]});
 const out=await listAgentUsageEvents(db,"tenant-1","agent-1",{since:100,until:200,after:"event-b",limit:2,eventType:"task.completed",now:100});
 assert.equal(out.items[0].eventType,"task.completed");
 assert.match(db.calls[0].sql,/event_type=\?/);
 assert.deepEqual(db.calls[0].args,["tenant-1","agent-1",100,200,"task.completed","task.completed","event-b"]);
 assert.match(db.calls[1].sql,/event_type=\?/);
 assert.match(db.calls[1].sql,/occurred_at>\? OR \(occurred_at=\? AND id>\?\)/);
 assert.deepEqual(db.calls[1].args,["tenant-1","agent-1",100,200,"task.completed","task.completed",123,123,"event-b",3]);
});

test("Agent usage event HTTP accepts valid numeric filters and event type",async()=>{
 const db=fakeDb();
 const response=await handleAgentUsageEventsRequest(
  new Request("https://hub/v1/agents/agent-1/usage/events?limit=10&since=100&until=200&eventType=task.completed"),
  db,
  {tenantId:"tenant-1",scopes:["agents:read","usage:read"]},
  "agent-1"
 );
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{items:[],nextCursor:null,period:{since:100,until:200}});
 assert.equal(db.calls.length,1);
 assert.match(db.calls[0].sql,/tenant_id=\? AND agent_id=\?/);
 assert.deepEqual(db.calls[0].args,["tenant-1","agent-1",100,200,"task.completed","task.completed",11]);
});

test("Agent usage event type rejects unsupported values and validates before DB",async()=>{
 const db=fakeDb();
 await assert.rejects(()=>listAgentUsageEvents(db,"tenant-1","agent-1",{eventType:"unknown"}),/eventType is unsupported/);
 const denied=await handleAgentUsageEventsRequest(new Request("https://hub/v1/agents/agent-1/usage/events?eventType=unknown"),db,{tenantId:"tenant-1",scopes:["agents:read"]},"agent-1");
 assert.equal(denied.status,403);
 const invalid=await handleAgentUsageEventsRequest(new Request("https://hub/v1/agents/agent-1/usage/events?eventType=unknown"),db,{tenantId:"tenant-1",scopes:["agents:read","usage:read"]},"agent-1");
 assert.equal(invalid.status,400);
 assert.equal(db.calls.length,0);
});

test("Agent usage event type rejects cursors outside the selected event type",async()=>{
 const db=fakeDb({agentUsageCursor:null});
 await assert.rejects(()=>listAgentUsageEvents(db,"tenant-1","agent-1",{since:100,until:200,after:"event-b",eventType:"task.completed"}),/cursor is invalid/);
 assert.equal(db.calls.length,1);
 assert.match(db.calls[0].sql,/event_type=\?/);
});


test("tenant usage event Agent and API-key filters are tenant-bound and cursor-fenced", async () => {
  const calls = [];
  const db = { prepare(sql) { return { bind(...args) { return {
    async first() { calls.push({ kind: "first", sql, args }); return { id: "event-cursor", occurred_at: 150 }; },
    async all() { calls.push({ kind: "all", sql, args }); return { results: [{ id: "event-next", event_type: "task.completed", units: 3, agent_id: "agent-1", api_key_id: "key-1", occurred_at: 150 }] }; },
  }; } }; } };
  const out = await listUsageEvents(db, "tenant-1", { since: 100, until: 200, after: "event-cursor", eventType: "task.completed", agentId: "agent-1", apiKeyId: "key-1", limit: 5 }, 100);
  assert.equal(out.items[0].agentId, "agent-1");
  assert.equal(calls.length, 2);
  assert.ok(calls[0].sql.includes("tenant_id=?"));
  assert.ok(calls[0].sql.includes("agent_id=?"));
  assert.ok(calls[0].sql.includes("api_key_id=?"));
  assert.ok(calls[0].sql.includes("id=?"));
  assert.ok(calls[1].sql.includes("agent_id=?"));
  assert.ok(calls[1].sql.includes("api_key_id=?"));
  assert.ok(calls[1].sql.includes("id>?"));
  assert.deepEqual(calls[0].args, ["tenant-1", 100, 200, "task.completed", "task.completed", "agent-1", "key-1", "event-cursor"]);
  assert.deepEqual(calls[1].args, ["tenant-1", 100, 200, "task.completed", "task.completed", "agent-1", "key-1", 150, 150, "event-cursor", 6]);
});

test("tenant usage event Agent and API-key filters validate before DB and are exposed over HTTP", async () => {
  const identity = { tenantId: "tenant-1", scopes: ["usage:read"] };
  const db = fakeDb({ events: [{ id: "event-1", event_type: "task.completed", units: 1, agent_id: "agent-1", occurred_at: 150 }] });
  const ok = await handleUsageRequest(new Request("https://hub/v1/usage/events?since=100&until=200&agentId=agent-1&apiKeyId=key-1"), db, identity);
  assert.equal(ok.status, 200);
  assert.ok(db.calls[0].sql.includes("agent_id=?"));
  assert.ok(db.calls[0].sql.includes("api_key_id=?"));
  for (const query of ["?agentId=", "?agentId=bad%20id", "?apiKeyId=a&apiKeyId=b", "?agentId=agent-1&unknown=1"]) {
    const invalidDb = fakeDb();
    const response = await handleUsageRequest(new Request("https://hub/v1/usage/events" + query), invalidDb, identity);
    assert.equal(response.status, 400, query);
    assert.equal(invalidDb.calls.length, 0);
  }
  const deniedDb = fakeDb();
  const denied = await handleUsageRequest(new Request("https://hub/v1/usage/events?agentId=agent-1"), deniedDb, { tenantId: "tenant-1", scopes: [] });
  assert.equal(denied.status, 403);
  assert.equal(deniedDb.calls.length, 0);
});

test("tenant usage event pagination uses tenant/filter-bound chronological composite cursor", async () => {
 const calls=[];
 const rows=[
  {id:"event-c",event_type:"task.completed",units:3,agent_id:"agent-1",occurred_at:123},
  {id:"event-d",event_type:"task.completed",units:2,agent_id:"agent-1",occurred_at:123},
 ];
 const db={prepare(sql){return {bind(...args){return {
  async first(){calls.push({sql,args});return {id:"event-b",occurred_at:123};},
  async all(){calls.push({sql,args});return {results:rows};},
 };}};}};
 const out=await listUsageEvents(db,"tenant-1",{
  since:100,until:200,after:"event-b",limit:2,eventType:"task.completed",agentId:"agent-1",apiKeyId:"key-1",
 },100);
 assert.deepEqual(out.items.map(item=>item.id),["event-c","event-d"]);
 assert.equal(out.items[0].occurredAt,123);
 assert.match(calls[0].sql,/tenant_id=\? AND occurred_at>=\? AND occurred_at<\?/);
 assert.match(calls[0].sql,/agent_id=\? AND api_key_id=\? AND id=\?/);
 assert.deepEqual(calls[0].args,["tenant-1",100,200,"task.completed","task.completed","agent-1","key-1","event-b"]);
 assert.match(calls[1].sql,/occurred_at>\? OR \(occurred_at=\? AND id>\?\)/);
 assert.match(calls[1].sql,/ORDER BY occurred_at ASC,id ASC LIMIT \?/);
 assert.deepEqual(calls[1].args,["tenant-1",100,200,"task.completed","task.completed","agent-1","key-1",123,123,"event-b",3]);
});

test("tenant usage event pagination rejects a cursor outside the active tenant and filters before page query", async () => {
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {
  async first(){calls.push({sql,args});return null;},
  async all(){calls.push({sql,args});return {results:[]};},
 };}};}};
 await assert.rejects(()=>listUsageEvents(db,"tenant-1",{since:100,until:200,after:"foreign",agentId:"agent-1"},100),/current usage event filters/);
 assert.equal(calls.length,1);
 assert.match(calls[0].sql,/tenant_id=\? AND occurred_at>=\? AND occurred_at<\? AND \(\?='' OR event_type=\?\) AND agent_id=\? AND id=\?/);
});
