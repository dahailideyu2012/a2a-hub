import test from "node:test";
import assert from "node:assert/strict";
import { scheduleSubscriptionCancellation, listSubscriptionEvents, handleSubscriptionLifecycleRequest } from "./subscription-lifecycle.js";

function mockDb({ prior = null, current = { id: "sub-1", status: "active", cancel_at_period_end: 0 }, rows = [], results = [{ meta: { changes: 1 } }, { meta: { changes: 1 } }] } = {}) {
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
        async all() { calls.push({ sql, args: this.args }); return { results: rows }; },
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


test("active billing plan catalog exposes only safe active entitlement fields", async () => {
  const db=mockDb({rows:[{plan_code:"free",included_units:1000},{plan_code:"pro",included_units:100000}]});
  const {listBillingPlans}=await import("./subscription-lifecycle.js");
  const result=await listBillingPlans(db);
  assert.deepEqual(result,{plans:[{code:"free",includedUnits:1000},{code:"pro",includedUnits:100000}]});
  assert.match(db.calls[0].sql,/WHERE active=1 ORDER BY included_units ASC,plan_code ASC/);
  assert.doesNotMatch(db.calls[0].sql,/provider|secret|price/i);
});

test("plan catalog route requires billing:read before DB access", async () => {
  const db=mockDb();
  const response=await handleSubscriptionLifecycleRequest(new Request("https://hub/v1/billing/subscriptions/plans"),db,{tenantId:"tenant-1",scopes:["billing:write"]});
  assert.equal(response.status,403);
  assert.equal(db.calls.length,0);
});


test("subscription detail lookup is tenant-bound and returns safe subscription fields", async () => {
  const db=mockDb({current:{id:"sub-1",plan_code:"pro",status:"active",provider:"stripe",provider_subscription_id:"psub-1",current_period_start:100,current_period_end:200,cancel_at_period_end:0,canceled_at:null,created_at:10,updated_at:20,included_units:100000}});
  const {getSubscriptionById}=await import("./subscription-lifecycle.js");
  const result=await getSubscriptionById(db,"tenant-1","sub-1");
  assert.equal(result.id,"sub-1");
  assert.equal(result.includedUnits,100000);
  assert.match(db.calls[0].sql,/WHERE s\.tenant_id=\? AND s\.id=\? LIMIT 1/);
  assert.deepEqual(db.calls[0].args,["tenant-1","sub-1"]);
  assert.doesNotMatch(db.calls[0].sql,/payload|secret|payment_method/i);
});

test("subscription detail route requires billing:read before DB and hides cross-tenant IDs", async () => {
  const deniedDb=mockDb();
  const denied=await handleSubscriptionLifecycleRequest(new Request("https://hub/v1/billing/subscriptions/sub-1"),deniedDb,{tenantId:"tenant-1",scopes:["billing:write"]});
  assert.equal(denied.status,403);
  assert.equal(deniedDb.calls.length,0);
  const missingDb=mockDb({current:null});
  const missing=await handleSubscriptionLifecycleRequest(new Request("https://hub/v1/billing/subscriptions/sub-other"),missingDb,{tenantId:"tenant-1",scopes:["billing:read"]});
  assert.equal(missing.status,404);
  assert.match(missingDb.calls[0].sql,/WHERE s\.tenant_id=\? AND s\.id=\? LIMIT 1/);
});


test("subscription event history is tenant scoped and uses stable descending pagination",async()=>{
 const db=mockDb({rows:[
  {id:"evt-3",event_type:"subscription.updated",from_status:"trialing",to_status:"active",occurred_at:30},
  {id:"evt-2",event_type:"subscription.created",from_status:null,to_status:"trialing",occurred_at:20},
 ]});
 const result=await listSubscriptionEvents(db,"tenant-1","sub-1",{limit:2});
 assert.equal(result.items.length,2);
 assert.equal(result.items[0].type,"subscription.updated");
 assert.equal(result.nextCursor,null);
 assert.match(db.calls[1].sql,/WHERE tenant_id=\? AND subscription_id=\? ORDER BY occurred_at DESC,id DESC LIMIT \?/);
 assert.deepEqual(db.calls[1].args,["tenant-1","sub-1",3]);
});

test("subscription event history resolves cursor inside tenant and subscription scope",async()=>{
 const db=mockDb({prior:{id:"evt-1",occurred_at:20},rows:[{id:"evt-2",event_type:"subscription.updated",from_status:"trialing",to_status:"active",occurred_at:20}]});
 const result=await listSubscriptionEvents(db,"tenant-1","sub-1",{limit:1,after:"evt-1"});
 assert.equal(result.items[0].id,"evt-2");
 assert.match(db.calls[1].sql,/WHERE tenant_id=\? AND subscription_id=\? AND id=\?/);
 assert.deepEqual(db.calls[1].args,["tenant-1","sub-1","evt-1"]);
 assert.match(db.calls[2].sql,/occurred_at<\? OR \(occurred_at=\? AND id<\?\)/);
 assert.deepEqual(db.calls[2].args,["tenant-1","sub-1",20,20,"evt-1",2]);
});

test("subscription event history rejects invalid or cross-tenant cursors before page query",async()=>{
 const db=mockDb({prior:null});
 await assert.rejects(()=>listSubscriptionEvents(db,"tenant-1","sub-1",{after:"foreign-event"}),/cursor is invalid/);
 assert.equal(db.calls.length,2);
 assert.match(db.calls[1].sql,/WHERE tenant_id=\? AND subscription_id=\? AND id=\?/);
});

test("subscription event history route enforces scope, validates query and hides missing subscriptions",async()=>{
 const deniedDb=mockDb();
 const denied=await handleSubscriptionLifecycleRequest(new Request("https://hub/v1/billing/subscriptions/sub-1/events"),deniedDb,{tenantId:"tenant-1",scopes:["billing:write"]});
 assert.equal(denied.status,403);
 assert.equal(deniedDb.calls.length,0);
 const invalidDb=mockDb();
 const invalid=await handleSubscriptionLifecycleRequest(new Request("https://hub/v1/billing/subscriptions/sub-1/events?after="),invalidDb,{tenantId:"tenant-1",scopes:["billing:read"]});
 assert.equal(invalid.status,400);
 assert.equal(invalidDb.calls.length,0);
 const missingDb=mockDb({current:null});
 const missing=await handleSubscriptionLifecycleRequest(new Request("https://hub/v1/billing/subscriptions/sub-missing/events"),missingDb,{tenantId:"tenant-1",scopes:["billing:read"]});
 assert.equal(missing.status,404);
 assert.equal(missingDb.calls.length,1);
});

test("subscription event route accepts valid numeric limit parameters", async () => {
  const identity = { tenantId: "tenant-1", scopes: ["billing:read"] };
  for (const limit of ["2", "100"]) {
    const db = mockDb({ rows: [] });
    const response = await handleSubscriptionLifecycleRequest(
      new Request("https://hub/v1/billing/subscriptions/sub-1/events?limit=" + limit),
      db,
      identity,
    );
    assert.equal(response.status, 200, "limit=" + limit);
    assert.equal(db.calls.length, 2, "limit=" + limit);
  }
});
