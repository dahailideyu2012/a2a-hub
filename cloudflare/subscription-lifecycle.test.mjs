import test from "node:test";
import assert from "node:assert/strict";
import { scheduleSubscriptionCancellation, resumeSubscriptionCancellation, handleSubscriptionLifecycleRequest, listSubscriptionEvents, handleSubscriptionEventHistoryRequest } from "./subscription-lifecycle.js";

function mockDb({ prior = null, current = { id: "sub-1", status: "active", cancel_at_period_end: 0 }, allRows = [], results = [{ meta: { changes: 1 } }, { meta: { changes: 1 } }] } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return {
        sql,
        args: [],
        bind(...args) { this.args = args; return this; },
        async first() {
          calls.push({ sql, args: this.args });
          return sql.includes("FROM subscription_events") ? prior : current;
        },
        async all() {
          calls.push({ sql, args: this.args });
          return { results: allRows };
        },
      };
    },
    async batch(statements) {
      calls.push(...statements.map((statement) => ({ sql: statement.sql, args: statement.args })));
      return results;
    },
  };
}

test("cancellation is tenant-fenced and atomically appends a period-end event", async () => {
  const db = mockDb();
  const result = await scheduleSubscriptionCancellation(db, {
    tenantId: "tenant-1", subscriptionId: "sub-1", idempotencyKey: "cancel-1", now: 50,
  });
  assert.equal(result.scheduled, true);
  assert.equal(result.replayed, false);
  assert.equal(db.calls.length, 4);
  assert.deepEqual(db.calls[0].args, ["tenant-1", "cancel-1"]);
  assert.deepEqual(db.calls[1].args, ["tenant-1", "sub-1"]);
  assert.match(db.calls[2].sql, /tenant_id=\? AND id=\? AND status IN/);
  assert.match(db.calls[2].sql, /cancel_at_period_end=0/);
  assert.match(db.calls[3].sql, /subscription\.cancellation_scheduled/);
  assert.match(db.calls[3].sql, /changes\(\)=1/);
});

test("same idempotency key replays only for the same tenant subscription", async () => {
  const db = mockDb({ prior: { subscription_id: "sub-1", event_type: "subscription.cancellation_scheduled" } });
  const result = await scheduleSubscriptionCancellation(db, {
    tenantId: "tenant-1", subscriptionId: "sub-1", idempotencyKey: "cancel-1", now: 50,
  });
  assert.deepEqual(result, { scheduled: true, replayed: true });
  assert.equal(db.calls.length, 1);
  await assert.rejects(
    () => scheduleSubscriptionCancellation(mockDb({ prior: { subscription_id: "sub-2", event_type: "subscription.cancellation_scheduled" } }), {
      tenantId: "tenant-1", subscriptionId: "sub-1", idempotencyKey: "cancel-1",
    }),
    (error) => error.code === "idempotency_conflict",
  );
});

test("missing, terminal and already scheduled subscriptions fail closed", async () => {
  await assert.rejects(
    () => scheduleSubscriptionCancellation(mockDb({ current: null }), {
      tenantId: "tenant-1", subscriptionId: "sub-1", idempotencyKey: "cancel-1",
    }),
    (error) => error.code === "subscription_not_found",
  );
  for (const current of [
    { id: "sub-1", status: "canceled", cancel_at_period_end: 0 },
    { id: "sub-1", status: "active", cancel_at_period_end: 1 },
    { id: "sub-1", status: "unpaid", cancel_at_period_end: 0 },
  ]) {
    await assert.rejects(
      () => scheduleSubscriptionCancellation(mockDb({ current }), {
        tenantId: "tenant-1", subscriptionId: "sub-1", idempotencyKey: "cancel-1",
      }),
      (error) => error.code === "subscription_not_cancellable",
    );
  }
});

test("partial batch results are rejected as a transaction conflict", async () => {
  const db = mockDb({ results: [{ meta: { changes: 1 } }, { meta: { changes: 0 } }] });
  await assert.rejects(
    () => scheduleSubscriptionCancellation(db, {
      tenantId: "tenant-1", subscriptionId: "sub-1", idempotencyKey: "cancel-1",
    }),
    (error) => error.code === "subscription_transition_conflict",
  );
});

test("billing:write scope is checked before database access", async () => {
  const db = mockDb();
  const request = new Request("https://hub/v1/billing/subscriptions/sub-1/cancel", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ idempotencyKey: "cancel-1" }),
  });
  const response = await handleSubscriptionLifecycleRequest(request, db, { tenantId: "tenant-1", scopes: ["billing:read"] });
  assert.equal(response.status, 403);
  assert.equal(db.calls.length, 0);
});

test("cancellation route validates method, JSON and body shape", async () => {
  const db = mockDb();
  const identity = { tenantId: "tenant-1", scopes: ["billing:write"] };
  const get = await handleSubscriptionLifecycleRequest(new Request("https://hub/v1/billing/subscriptions/sub-1/cancel"), db, identity);
  assert.equal(get.status, 405);
  const invalid = await handleSubscriptionLifecycleRequest(new Request("https://hub/v1/billing/subscriptions/sub-1/cancel", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ idempotencyKey: "x", metadata: { token: "bad" } }),
  }), db, identity);
  assert.equal(invalid.status, 400);
  assert.equal(db.calls.length, 0);
});


test("subscription event history is tenant scoped, bounded, ordered and projects no idempotency data", async () => {
  const db = mockDb({ allRows: [
    { id: "evt-2", subscription_id: "sub-1", event_type: "subscription.cancellation_scheduled", from_status: "active", to_status: "active", occurred_at: 200, idempotency_key: "secret-key" },
  ] });
  const result = await listSubscriptionEvents(db, "tenant-1", { since: 100, until: 300, limit: 10 });
  assert.deepEqual(result.items, [{
    id: "evt-2", subscriptionId: "sub-1", eventType: "subscription.cancellation_scheduled",
    fromStatus: "active", toStatus: "active", occurredAt: 200,
  }]);
  assert.equal(result.nextCursor, null);
  assert.match(db.calls[0].sql, /WHERE tenant_id=\? AND occurred_at>=\? AND occurred_at<\?/);
  assert.match(db.calls[0].sql, /ORDER BY occurred_at DESC,id DESC LIMIT \?/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 300, 11]);
  assert.doesNotMatch(JSON.stringify(result), /idempotencyKey|idempotency_key/);
});

test("subscription event history binds cursor to tenant, time range and subscription filter", async () => {
  const db = mockDb({
    prior: { id: "evt-cursor", subscription_id: "sub-1", occurred_at: 200 },
    allRows: [{ id: "evt-next", subscription_id: "sub-1", event_type: "subscription.cancellation_scheduled", from_status: "active", to_status: "active", occurred_at: 190 }],
  });
  const result = await listSubscriptionEvents(db, "tenant-1", {
    since: 100, until: 300, subscriptionId: "sub-1", after: "evt-cursor", limit: 5,
  });
  assert.equal(result.items[0].id, "evt-next");
  assert.match(db.calls[0].sql, /tenant_id=\? AND occurred_at>=\? AND occurred_at<\? AND subscription_id=\? AND id=\?/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 300, "sub-1", "evt-cursor"]);
  assert.match(db.calls[1].sql, /occurred_at<\? OR \(occurred_at=\? AND id<\?\)/);
  assert.deepEqual(db.calls[1].args, ["tenant-1", 100, 300, "sub-1", 200, 200, "evt-cursor", 6]);
});

test("subscription event history route checks scope and rejects malformed parameters before DB", async () => {
  const deniedDb = mockDb();
  const denied = await handleSubscriptionEventHistoryRequest(
    new Request("https://hub/v1/billing/subscription-events"), deniedDb,
    { tenantId: "tenant-1", scopes: ["billing:write"] },
  );
  assert.equal(denied.status, 403);
  assert.equal(deniedDb.calls.length, 0);

  const db = mockDb();
  const identity = { tenantId: "tenant-1", scopes: ["billing:read"] };
  for (const query of ["?limit=1&limit=2", "?since=", "?unknown=1", "?since=nope", "?subscriptionId="]) {
    const response = await handleSubscriptionEventHistoryRequest(
      new Request("https://hub/v1/billing/subscription-events" + query), db, identity,
    );
    assert.equal(response.status, 400, query);
  }
  assert.equal(db.calls.length, 0);
});

test("subscription event history rejects a cursor outside the current tenant or filters", async () => {
  const db = mockDb({ prior: null });
  await assert.rejects(
    () => listSubscriptionEvents(db, "tenant-1", { since: 100, until: 300, after: "foreign-event" }),
    /cursor is invalid/,
  );
  assert.equal(db.calls.length, 1);
  assert.match(db.calls[0].sql, /WHERE tenant_id=\? AND occurred_at>=\? AND occurred_at<\? AND id=\?/);
});


test("subscription event type filter is applied identically to cursor and page SQL", async () => {
 const db=mockDb({
  prior:{id:"evt-cursor",subscription_id:"sub-1",event_type:"subscription.updated",occurred_at:200},
  allRows:[{id:"evt-next",subscription_id:"sub-1",event_type:"subscription.updated",from_status:"active",to_status:"past_due",occurred_at:190}],
 });
 const result=await listSubscriptionEvents(db,"tenant-1",{since:100,until:300,subscriptionId:"sub-1",eventType:"subscription.updated",after:"evt-cursor",limit:4});
 assert.equal(result.items[0].id,"evt-next");
 assert.match(db.calls[0].sql,/event_type=\? AND id=\?/);
 assert.deepEqual(db.calls[0].args,["tenant-1",100,300,"sub-1","subscription.updated","evt-cursor"]);
 assert.match(db.calls[1].sql,/event_type=\? AND \(occurred_at<\?/);
 assert.deepEqual(db.calls[1].args,["tenant-1",100,300,"sub-1","subscription.updated",200,200,"evt-cursor",5]);
});

test("subscription event type filter rejects invalid values before database access", async () => {
 const db=mockDb();
 await assert.rejects(()=>listSubscriptionEvents(db,"tenant-1",{since:100,until:300,eventType:"bad event"}),/eventType/);
 const response=await handleSubscriptionEventHistoryRequest(
  new Request("https://hub/v1/billing/subscription-events?eventType="),db,
  {tenantId:"tenant-1",scopes:["billing:read"]},
 );
 assert.equal(response.status,400);
 assert.equal(db.calls.length,0);
});


test("subscription event status filters fence both cursor and page queries", async () => {
 const db=mockDb({
  prior:{id:"evt-cursor",subscription_id:"sub-1",event_type:"subscription.updated",occurred_at:200},
  allRows:[{id:"evt-next",subscription_id:"sub-1",event_type:"subscription.updated",from_status:"active",to_status:"past_due",occurred_at:190}],
 });
 const result=await listSubscriptionEvents(db,"tenant-1",{since:100,until:300,fromStatus:"active",toStatus:"past_due",after:"evt-cursor",limit:4});
 assert.equal(result.items[0].id,"evt-next");
 assert.match(db.calls[0].sql,/from_status=\? AND to_status=\? AND id=\?/);
 assert.deepEqual(db.calls[0].args,["tenant-1",100,300,"active","past_due","evt-cursor"]);
 assert.match(db.calls[1].sql,/from_status=\? AND to_status=\? AND \(occurred_at<\?/);
 assert.deepEqual(db.calls[1].args,["tenant-1",100,300,"active","past_due",200,200,"evt-cursor",5]);
});

test("subscription event status filters reject malformed values before DB access", async () => {
 const db=mockDb();
 for (const query of ["?fromStatus=Bad%20Status","?toStatus=","?fromStatus=active&fromStatus=failed","?unknown=1"]) {
  const response=await handleSubscriptionEventHistoryRequest(new Request("https://hub/v1/billing/subscription-events"+query),db,{tenantId:"tenant-1",scopes:["billing:read"]});
  assert.equal(response.status,400,query);
 }
 assert.equal(db.calls.length,0);
});

test("resuming a scheduled cancellation is tenant-fenced and atomically appends an event", async () => {
 const db=mockDb({current:{id:"sub-1",status:"active",cancel_at_period_end:1}});
 const result=await resumeSubscriptionCancellation(db,{tenantId:"tenant-1",subscriptionId:"sub-1",idempotencyKey:"resume-1",now:60});
 assert.equal(result.resumed,true);
 assert.equal(result.replayed,false);
 assert.equal(db.calls.length,4);
 assert.match(db.calls[2].sql,/UPDATE subscriptions SET cancel_at_period_end=0/);
 assert.deepEqual(db.calls[2].args,[60,"tenant-1","sub-1"]);
 assert.match(db.calls[3].sql,/subscription\.cancellation_unscheduled/);
 assert.deepEqual(db.calls[3].args,[result.eventId,"resume-1",60,"tenant-1","sub-1"]);
});
test("resuming a cancellation is idempotent and rejects mismatched replay keys", async () => {
 const replay=mockDb({prior:{subscription_id:"sub-1",event_type:"subscription.cancellation_unscheduled"}});
 assert.deepEqual(await resumeSubscriptionCancellation(replay,{tenantId:"tenant-1",subscriptionId:"sub-1",idempotencyKey:"resume-1",now:60}),{resumed:true,replayed:true});
 assert.equal(replay.calls.length,1);
 const conflict=mockDb({prior:{subscription_id:"sub-2",event_type:"subscription.cancellation_unscheduled"}});
 await assert.rejects(()=>resumeSubscriptionCancellation(conflict,{tenantId:"tenant-1",subscriptionId:"sub-1",idempotencyKey:"resume-1",now:60}),e=>e.code==="idempotency_conflict");
 assert.equal(conflict.calls.length,1);
});
test("resuming requires an active scheduled cancellation", async () => {
 const db=mockDb({current:{id:"sub-1",status:"active",cancel_at_period_end:0}});
 await assert.rejects(()=>resumeSubscriptionCancellation(db,{tenantId:"tenant-1",subscriptionId:"sub-1",idempotencyKey:"resume-1",now:60}),e=>e.code==="subscription_not_resumable");
 assert.equal(db.calls.length,2);
});
test("resume-cancellation HTTP route enforces billing:write before body or DB", async () => {
 const db=mockDb();
 const denied=await handleSubscriptionLifecycleRequest(new Request("https://hub/v1/billing/subscriptions/sub-1/resume-cancellation",{method:"POST",body:"not-json"}),db,{tenantId:"tenant-1",scopes:["billing:read"]});
 assert.equal(denied.status,403);
 assert.equal(db.calls.length,0);
});
test("resume-cancellation HTTP route returns accepted transition result", async () => {
 const db=mockDb({current:{id:"sub-1",status:"active",cancel_at_period_end:1}});
 const response=await handleSubscriptionLifecycleRequest(new Request("https://hub/v1/billing/subscriptions/sub-1/resume-cancellation",{
  method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({idempotencyKey:"resume-1"}),
 }),db,{tenantId:"tenant-1",scopes:["billing:write"]});
 assert.equal(response.status,202);
 assert.equal((await response.json()).resumed,true);
});
