import test from "node:test";
import assert from "node:assert/strict";
import { getUsageSummary, recordUsage, prepareUsageReservation, handleUsageRequest, listUsageEvents, exportUsageEventsCsv, getAgentUsageSummary, handleAgentUsageRequest, listAgentUsageEvents, handleAgentUsageEventsRequest, PLAN_LIMITS } from "./usage-metering.js";

function fakeDb({ tenant = { plan_code: "free", status: "active" }, includedUnits, existing = null, used = 0, changes = 1, events = [], agentUsage = null, agentUsageCursor = null, tenantUsageCursor = null } = {}) {
  const calls = [];
  const tenantRow = tenant && { ...tenant, included_units: includedUnits ?? tenant.included_units ?? null };
  return { calls, prepare(sql) { return { bind(...args) { return {
    async first() {
      calls.push({ sql, args });
      if (sql.includes("SELECT id,occurred_at FROM usage_events") && sql.includes("agent_id=?") && sql.includes("AND id=? LIMIT 1")) return agentUsageCursor;
      if (sql.includes("SELECT id,occurred_at FROM usage_events") && sql.includes("AND id=? LIMIT 1")) return tenantUsageCursor;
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


test("tenant usage event history uses chronological tenant/time/filter-bound keyset pagination", async () => {
  const db = fakeDb({
    tenantUsageCursor: { id: "event-b", occurred_at: 123 },
    events: [
      { id: "event-c", event_type: "message.accepted", units: 3, agent_id: "agent-1", occurred_at: 123 },
      { id: "event-d", event_type: "message.accepted", units: 2, agent_id: "agent-2", occurred_at: 124 },
    ],
  });
  const out = await listUsageEvents(db, "tenant-1", {
    since: 100, until: 200, eventType: "message.accepted", after: "event-b", limit: 2,
  }, 100);
  assert.deepEqual(out.items.map(x => x.id), ["event-c", "event-d"]);
  assert.equal(out.nextCursor, null);
  assert.ok(db.calls[0].sql.includes("WHERE tenant_id=? AND occurred_at>=? AND occurred_at<? AND (?='' OR event_type=?) AND id=? LIMIT 1"));
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 200, "message.accepted", "message.accepted", "event-b"]);
  assert.ok(db.calls[1].sql.includes("(occurred_at>? OR (occurred_at=? AND id>?))"));
  assert.ok(db.calls[1].sql.includes("ORDER BY occurred_at ASC,id ASC LIMIT ?"));
  assert.deepEqual(db.calls[1].args, ["tenant-1", 100, 200, "message.accepted", "message.accepted", 123, 123, "event-b", 3]);
});

test("tenant usage cursor rejects foreign, out-of-window and cross-filter cursors before page query", async () => {
  const db = fakeDb({ tenantUsageCursor: null });
  await assert.rejects(() => listUsageEvents(db, "tenant-1", {
    since: 100, until: 200, eventType: "task.completed", after: "event-foreign",
  }, 100), /cursor is invalid/);
  assert.equal(db.calls.length, 1);
  assert.ok(db.calls[0].sql.includes("tenant_id=?"));
  assert.ok(db.calls[0].sql.includes("occurred_at>=?"));
  assert.ok(db.calls[0].sql.includes("event_type=?"));
});

test("tenant usage event HTTP rejects empty and duplicate filters before database access", async () => {
  for (const query of ["since=", "until=", "limit=", "after=", "eventType=", "since=100&since=101", "eventType=message.accepted&eventType=task.completed"]) {
    const db = fakeDb();
    const response = await handleUsageRequest(new Request("https://hub/v1/usage/events?" + query), db, {
      tenantId: "tenant-1", scopes: ["usage:read"],
    });
    assert.equal(response.status, 400, query);
    assert.equal(db.calls.length, 0, query);
  }
});
