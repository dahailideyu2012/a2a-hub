import test from "node:test";
import assert from "node:assert/strict";
import { getUsageSummary, getApiKeyUsageSummary, recordUsage, prepareUsageReservation, handleUsageRequest, listUsageEvents, PLAN_LIMITS } from "./usage-metering.js";

function fakeDb({ tenant = { plan_code: "free", status: "active" }, includedUnits, existing = null, used = 0, changes = 1, events = [], cursorRow = null, apiKeyUsageRow = null } = {}) {
  const calls = [];
  const tenantRow = tenant && { ...tenant, included_units: includedUnits ?? tenant.included_units ?? null };
  return { calls, prepare(sql) { return { bind(...args) { return {
    async first() {
      calls.push({ sql, args });
      if (sql.includes("SELECT id,occurred_at FROM usage_events")) return cursorRow;
      if (sql.includes("FROM api_keys k LEFT JOIN usage_events")) return apiKeyUsageRow;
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
  assert.match(db.calls[0].sql, /ORDER BY occurred_at ASC,id ASC/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 1764547200, 1764547300, 1764547200, 1764547200, "", "message.accepted", 2]);
  await assert.rejects(() => listUsageEvents(db, "tenant-1", { since: 100, until: 100 }), /time range is invalid/);
  await assert.rejects(() => listUsageEvents(db, "tenant-1", { since: 1, until: 40000000 }), /366 days/);
});

test("usage event cursor is tenant-, time- and event-type-scoped with stable equal-time seek", async () => {
  const cursorRow = { id: "event-1", occurred_at: 1764547201 };
  const events = [{ id: "event-2", event_type: "message.accepted", units: 3, agent_id: "agent-2", occurred_at: 1764547201 }];
  const db = fakeDb({ events, cursorRow });
  const result = await listUsageEvents(db, "tenant-1", {
    since: 1764547200, until: 1764547300, eventType: "message.accepted", limit: 1, after: "event-1",
  }, 1764547200);
  assert.equal(result.items[0].id, "event-2");
  assert.match(db.calls[0].sql, /WHERE tenant_id=\? AND id=\?/);
  assert.match(db.calls[0].sql, /event_type=\?/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", "event-1", 1764547200, 1764547300, "message.accepted"]);
  assert.match(db.calls[1].sql, /occurred_at>\? OR \(occurred_at=\? AND id>\?\)/);
  assert.match(db.calls[1].sql, /ORDER BY occurred_at ASC,id ASC/);
  assert.deepEqual(db.calls[1].args, ["tenant-1", 1764547200, 1764547300, 1764547201, 1764547201, "event-1", "message.accepted", 2]);
  const missing = fakeDb();
  await assert.rejects(() => listUsageEvents(missing, "tenant-1", {
    since: 1764547200, until: 1764547300, after: "event-foreign",
  }, 1764547200), /after cursor is invalid/);
  assert.equal(missing.calls.length, 1);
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


test("usage event history filters by API key and agent with tenant-bound cursor predicates", async () => {
  const cursorRow = { id: "event-1", occurred_at: 1764547201 };
  const events = [{ id: "event-2", event_type: "task.submitted", units: 1, api_key_id: "key-1", agent_id: "agent-1", occurred_at: 1764547201 }];
  const db = fakeDb({ events, cursorRow });
  const result = await listUsageEvents(db, "tenant-1", {
    since: 1764547200, until: 1764547300, after: "event-1",
    eventType: "task.submitted", apiKeyId: "key-1", agentId: "agent-1", limit: 1,
  }, 1764547200);
  assert.equal(result.items[0].apiKeyId, "key-1");
  assert.equal(result.items[0].agentId, "agent-1");
  assert.match(db.calls[0].sql, /WHERE tenant_id=\? AND id=\?.*api_key_id=\?.*agent_id=\?/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", "event-1", 1764547200, 1764547300, "task.submitted", "key-1", "agent-1"]);
  assert.match(db.calls[1].sql, /api_key_id=\? AND agent_id=\?/);
  assert.match(db.calls[1].sql, /ORDER BY occurred_at ASC,id ASC/);
  assert.deepEqual(db.calls[1].args, ["tenant-1", 1764547200, 1764547300, 1764547201, 1764547201, "event-1", "task.submitted", "key-1", "agent-1", 2]);
});

test("usage event filters reject malformed IDs before database access", async () => {
  const db = fakeDb();
  await assert.rejects(() => listUsageEvents(db, "tenant-1", { apiKeyId: "../other" }), /apiKeyId is invalid/);
  await assert.rejects(() => listUsageEvents(db, "tenant-1", { agentId: "bad id" }), /agentId is invalid/);
  assert.equal(db.calls.length, 0);
});

test("usage event HTTP filters reject duplicate and empty values before database access", async () => {
  const identity = { tenantId: "tenant-1", scopes: ["usage:read"] };
  for (const query of [
    "?apiKeyId=key-1&apiKeyId=key-2",
    "?agentId=",
    "?eventType=task.submitted&eventType=message.accepted",
    "?unknown=1",
  ]) {
    const db = fakeDb();
    const response = await handleUsageRequest(new Request("https://hub/v1/usage/events" + query), db, identity);
    assert.equal(response.status, 400, query);
    assert.equal(db.calls.length, 0, query);
  }
});


test("API key usage summary is tenant scoped and reports safe aggregate metrics",async()=>{
 const row={api_key_id:"key-1",label:"automation",status:"revoked",used_units:42,event_count:7,first_used_at:100,last_used_at:200};
 const db=fakeDb({apiKeyUsageRow:row});
 const result=await getApiKeyUsageSummary(db,"tenant-1","key-1",{since:50,until:250},250);
 assert.deepEqual(result,{apiKeyId:"key-1",label:"automation",status:"revoked",period:{since:50,until:250},used:42,events:7,firstUsedAt:100,lastUsedAt:200});
 assert.match(db.calls[0].sql,/k\.tenant_id=\? AND k\.id=\?/);
 assert.match(db.calls[0].sql,/u\.tenant_id=k\.tenant_id AND u\.api_key_id=k\.id/);
 assert.deepEqual(db.calls[0].args,[50,250,"tenant-1","key-1"]);
 assert.doesNotMatch(JSON.stringify(result),/hash|secret|token/i);
});

test("API key usage summary validates IDs and time range before database access",async()=>{
 const db=fakeDb();
 await assert.rejects(()=>getApiKeyUsageSummary(db,"tenant-1","bad id",{since:1,until:2},2),/apiKeyId is invalid/);
 await assert.rejects(()=>getApiKeyUsageSummary(db,"tenant-1","key-1",{since:5,until:5},5),/time range/);
 assert.equal(db.calls.length,0);
});

test("API key usage route enforces scope and hides missing or cross-tenant keys",async()=>{
 const deniedDb=fakeDb();
 const denied=await handleUsageRequest(new Request("https://hub/v1/usage/api-keys/key-1"),deniedDb,{tenantId:"tenant-1",scopes:[]});
 assert.equal(denied.status,403);
 assert.equal(deniedDb.calls.length,0);
 const missingDb=fakeDb({apiKeyUsageRow:null});
 const missing=await handleUsageRequest(new Request("https://hub/v1/usage/api-keys/key-other"),missingDb,{tenantId:"tenant-1",scopes:["usage:read"]});
 assert.equal(missing.status,404);
 assert.equal(missingDb.calls[0].args[2],"tenant-1");
 assert.equal(missingDb.calls[0].args[3],"key-other");
});

test("API key usage route rejects duplicate, empty, unknown and malformed parameters before database access",async()=>{
 const identity={tenantId:"tenant-1",scopes:["usage:read"]};
 for(const suffix of ["/bad%20id","/key-1?since=&until=2","/key-1?since=1&since=2","/key-1?unknown=1"]){
  const db=fakeDb();
  const response=await handleUsageRequest(new Request("https://hub/v1/usage/api-keys"+suffix),db,identity);
  assert.equal(response.status,400);
  assert.equal(db.calls.length,0);
 }
});

test("API key usage route accepts valid numeric since and until parameters", async () => {
  const db = fakeDb({ apiKeyUsageRow: {
    api_key_id: "key-1", label: "automation", status: "active",
    used_units: 12, event_count: 3, first_used_at: 1100, last_used_at: 1900,
  } });
  const response = await handleUsageRequest(
    new Request("https://hub/v1/usage/api-keys/key-1?since=1000&until=2000"),
    db,
    { tenantId: "tenant-1", scopes: ["usage:read"] },
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.usage.period.since, 1000);
  assert.equal(body.usage.period.until, 2000);
  assert.equal(db.calls.length, 1);
});
