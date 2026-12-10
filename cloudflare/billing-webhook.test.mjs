import test from "node:test";
import assert from "node:assert/strict";
import { handleBillingWebhook } from "./billing-webhook.js";

const SECRET = "test-webhook-secret-with-at-least-32-characters";
const NOW = 1_800_000_000;
const SUB_EVENT = {
  id: "evt_sub_123", type: "subscription.updated", created: NOW, tenantId: "tenant-1",
  data: { providerSubscriptionId: "sub_1", planCode: "pro", status: "active", currentPeriodStart: NOW, currentPeriodEnd: NOW + 86400 },
};
const INVOICE_EVENT = {
  id: "evt_inv_123", type: "invoice.paid", created: NOW, tenantId: "tenant-1",
  data: { providerInvoiceId: "inv_1", providerSubscriptionId: "sub_1", status: "paid", currency: "USD", amountDue: 1200, amountPaid: 1200 },
};

async function sign(secret, timestamp, body) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(timestamp + "." + body)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function requestFor(event = SUB_EVENT, timestamp = NOW, secret = SECRET) {
  const body = JSON.stringify(event);
  const signature = await sign(secret, timestamp, body);
  return new Request("https://hub.example/v1/billing/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-a2a-signature": `t=${timestamp},v1=${signature}` },
    body,
  });
}
function dbMock({ prior = null, existingSubscription = null, existingInvoice = null, batchResults = [{meta:{changes:1}},{meta:{changes:1}},{meta:{changes:1}},{meta:{changes:1}}] } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return {
        sql, args: [],
        bind(...args) { this.args = args; return this; },
        async run() { calls.push({kind:"run",sql,args:this.args}); return {meta:{changes:1}}; },
        async first() {
          calls.push({kind:"first",sql,args:this.args});
          if (sql.includes("FROM billing_provider_events")) return prior;
          if (sql.includes("FROM subscriptions")) return existingSubscription;
          if (sql.includes("FROM billing_invoices")) return existingInvoice;
          return null;
        },
      };
    },
    async batch(statements) {
      calls.push(...statements.map(statement => ({kind:"batch",sql:statement.sql,args:statement.args})));
      return batchResults;
    },
  };
}

test("valid signed subscription webhook applies normalized state and stores only digest", async () => {
  const db = dbMock();
  const response = await handleBillingWebhook(await requestFor(), db, SECRET, "generic", NOW);
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { accepted: true, duplicate: false, eventId: SUB_EVENT.id });
  const insert = db.calls.find(call => call.kind === "batch" && call.sql.includes("INSERT INTO billing_provider_events"));
  assert.equal(insert.args[2], SUB_EVENT.id);
  assert.equal(insert.args[3], SUB_EVENT.tenantId);
  assert.equal(insert.args[5].length, 64);
  assert.equal(JSON.stringify(insert.args).includes(SECRET), false);
  assert.equal(JSON.stringify(insert.args).includes(JSON.stringify(SUB_EVENT.data)), false);
  assert.equal(db.calls.filter(call => call.kind === "batch").length, 4);
});

test("valid signed invoice webhook applies invoice snapshot and event status atomically", async () => {
  const db = dbMock();
  const response = await handleBillingWebhook(await requestFor(INVOICE_EVENT), db, SECRET, "generic", NOW);
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { accepted: true, duplicate: false, eventId: INVOICE_EVENT.id });
  const batch = db.calls.filter(call => call.kind === "batch");
  assert.equal(batch.length, 3);
  assert.ok(batch.some(call => call.sql.includes("INSERT INTO billing_invoices")));
  assert.ok(batch.some(call => call.sql.includes("UPDATE billing_provider_events SET status='applied'")));
  assert.match(batch[1].sql,/changes\(\)=1/);
  assert.match(batch[2].sql,/changes\(\)=1/);
});

test("exact signed replay is idempotent and changed digest or tenant conflicts", async () => {
  const body = JSON.stringify(SUB_EVENT);
  const digestBytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)));
  const digest = Array.from(digestBytes, byte => byte.toString(16).padStart(2, "0")).join("");
  const replay = dbMock({prior:{tenant_id:"tenant-1",payload_digest:digest,status:"applied"}});
  const replayResponse = await handleBillingWebhook(await requestFor(), replay, SECRET, "generic", NOW);
  assert.equal(replayResponse.status, 200);
  assert.equal((await replayResponse.json()).duplicate, true);
  assert.equal(replay.calls.some(call => call.kind === "batch"), false);

  const conflict = dbMock({prior:{tenant_id:"tenant-2",payload_digest:"f".repeat(64),status:"applied"}});
  const conflictResponse = await handleBillingWebhook(await requestFor(), conflict, SECRET, "generic", NOW);
  assert.equal(conflictResponse.status, 409);
});

test("invalid signature, stale timestamp, unsupported type and unknown fields fail closed", async () => {
  const untouched = dbMock();
  assert.equal((await handleBillingWebhook(await requestFor(SUB_EVENT, NOW, "other-secret-with-at-least-32-characters"), untouched, SECRET, "generic", NOW)).status, 401);
  assert.equal((await handleBillingWebhook(await requestFor(SUB_EVENT, NOW - 301), untouched, SECRET, "generic", NOW)).status, 401);
  assert.equal((await handleBillingWebhook(await requestFor({...SUB_EVENT,type:"customer.updated"}), untouched, SECRET, "generic", NOW)).status, 400);
  assert.equal((await handleBillingWebhook(await requestFor({...SUB_EVENT,data:{...SUB_EVENT.data,apiKey:"secret"}}), untouched, SECRET, "generic", NOW)).status, 400);
  assert.equal(untouched.calls.length, 0);
});

test("body bounds, provider configuration and method are enforced", async () => {
  const db = dbMock();
  const large = new Request("https://hub.example/v1/billing/webhook", {method:"POST",headers:{"content-type":"application/json"},body:"x".repeat(65*1024)});
  assert.equal((await handleBillingWebhook(large,db,SECRET,"generic",NOW)).status,413);
  assert.equal((await handleBillingWebhook(new Request("https://hub.example/v1/billing/webhook"),db,SECRET,"generic",NOW)).status,405);
  assert.equal((await handleBillingWebhook(await requestFor(),db,"","generic",NOW)).status,503);
  assert.equal((await handleBillingWebhook(await requestFor(),db,SECRET,"invalid provider",NOW)).status,503);
  assert.equal(db.calls.length,0);
});

test("invoice event with a cross-tenant provider invoice ID is rejected and event marked rejected",async()=>{
  const db=dbMock({existingInvoice:{tenant_id:"tenant-2"},batchResults:[{meta:{changes:1}},{meta:{changes:0}},{meta:{changes:0}}]});
  const response=await handleBillingWebhook(await requestFor(INVOICE_EVENT),db,SECRET,"generic",NOW);
  assert.equal(response.status,409);
  assert.ok(db.calls.some(call=>call.kind==="run"&&call.sql.includes("status='rejected'")));
});

test("inactive tenant cannot persist a provider event",async()=>{
  const db=dbMock({batchResults:[{meta:{changes:0}},{meta:{changes:0}},{meta:{changes:0}},{meta:{changes:0}}]});
  const response=await handleBillingWebhook(await requestFor(),db,SECRET,"generic",NOW);
  assert.equal(response.status,404);
});


async function stripeRequestFor(event, timestamp = NOW, secret = SECRET, signatures = 1) {
  const body = JSON.stringify(event);
  const signature = await sign(secret, timestamp, body);
  const invalid = "0".repeat(64);
  const values = Array.from({ length: signatures - 1 }, () => "v1=" + invalid);
  values.push("v1=" + signature);
  return new Request("https://hub.example/v1/billing/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": "t=" + timestamp + "," + values.join(",") },
    body,
  });
}

test("Stripe-native subscription webhook verifies Stripe-Signature and normalizes metadata", async () => {
  const stripeEvent = {
    id: "evt_stripe_123", type: "customer.subscription.updated", created: NOW,
    data: { object: {
      id: "sub_stripe_123", status: "active", current_period_start: NOW,
      current_period_end: NOW + 86400, cancel_at_period_end: false,
      metadata: { tenant_id: "tenant-1", plan_code: "pro" },
    } },
  };
  const db = dbMock();
  const response = await handleBillingWebhook(await stripeRequestFor(stripeEvent, NOW, SECRET, 2), db, SECRET, "stripe", NOW);
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { accepted: true, duplicate: false, eventId: stripeEvent.id });
  const eventInsert = db.calls.find(call => call.kind === "batch" && call.sql.includes("INSERT INTO billing_provider_events"));
  assert.equal(eventInsert.args[1], "stripe");
  assert.equal(eventInsert.args[2], stripeEvent.id);
  assert.equal(eventInsert.args[3], "tenant-1");
});

test("Stripe-native invoice webhook normalizes currency, subscription and paid timestamp", async () => {
  const stripeEvent = {
    id: "evt_invoice_123", type: "invoice.paid", created: NOW,
    data: { object: {
      id: "in_stripe_123", subscription: "sub_stripe_123", number: "INV-123",
      status: "paid", currency: "usd", amount_due: 1200, amount_paid: 1200,
      period_start: NOW - 86400, period_end: NOW,
      status_transitions: { paid_at: NOW },
      metadata: { tenant_id: "tenant-1" },
    } },
  };
  const db = dbMock();
  const response = await handleBillingWebhook(await stripeRequestFor(stripeEvent), db, SECRET, "stripe", NOW);
  assert.equal(response.status, 202);
  const invoiceInsert = db.calls.find(call => call.kind === "batch" && call.sql.includes("INSERT INTO billing_invoices"));
  assert.equal(invoiceInsert.args[3], "in_stripe_123");
  assert.equal(invoiceInsert.args[6], "USD");
  assert.equal(invoiceInsert.args[12], NOW);
});

test("Stripe signature rejects bad signatures and stale timestamps before database access", async () => {
  const event = { id: "evt_bad_123", type: "customer.subscription.updated", created: NOW, data: { object: {
    id: "sub_bad_123", status: "active", metadata: { tenant_id: "tenant-1", plan_code: "pro" },
  } } };
  const db = dbMock();
  const bad = await stripeRequestFor(event, NOW, "other-webhook-secret-with-at-least-32-characters");
  assert.equal((await handleBillingWebhook(bad, db, SECRET, "stripe", NOW)).status, 401);
  const stale = await stripeRequestFor(event, NOW - 301);
  assert.equal((await handleBillingWebhook(stale, db, SECRET, "stripe", NOW)).status, 401);
  assert.equal(db.calls.length, 0);
});


test("Stripe invoice inherits tenant metadata from subscription details when invoice metadata is empty", async () => {
  const stripeEvent = {
    id: "evt_invoice_metadata_123", type: "invoice.paid", created: NOW,
    data: { object: {
      id: "in_metadata_123", subscription: "sub_metadata_123",
      status: "paid", currency: "usd", amount_due: 500, amount_paid: 500,
      subscription_details: { metadata: { tenant_id: "tenant-1" } },
      metadata: {},
    } },
  };
  const db = dbMock();
  const response = await handleBillingWebhook(await stripeRequestFor(stripeEvent), db, SECRET, "stripe", NOW);
  assert.equal(response.status, 202);
  const insert = db.calls.find(call => call.kind === "batch" && call.sql.includes("INSERT INTO billing_provider_events"));
  assert.equal(insert.args[3], "tenant-1");
});
