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
function dbMock({ insertChanges = 1, prior = null, existingSubscription = null, invoiceChanges = 1, markChanges = 1, batchResults = null } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return {
        sql, args: [],
        bind(...args) {
          this.args = args;
          calls.push({ kind: "bound", sql, args });
          return {
            sql, args,
            async run() {
              calls.push({ kind: "run", sql, args });
              if (sql.includes("INSERT INTO billing_provider_events")) return { meta: { changes: insertChanges } };
              if (sql.includes("INSERT INTO billing_invoices")) return { meta: { changes: invoiceChanges } };
              if (sql.includes("UPDATE billing_provider_events")) return { meta: { changes: markChanges } };
              return { meta: { changes: 1 } };
            },
            async first() {
              calls.push({ kind: "first", sql, args });
              if (sql.includes("FROM billing_provider_events")) return prior;
              if (sql.includes("FROM subscriptions")) return existingSubscription;
              return null;
            },
          };
        },
      };
    },
    async batch(statements) {
      calls.push(...statements.map((statement) => ({ kind: "batch", sql: statement.sql || null, args: statement.args || [] })));
      return batchResults || [
        { meta: { changes: insertChanges } },
        { meta: { changes: 1 } },
        { meta: { changes: 1 } },
        { meta: { changes: 1 } },
      ];
    },
  };
}

test("valid signed subscription webhook applies normalized state and stores only digest", async () => {
  const db = dbMock();
  const response = await handleBillingWebhook(await requestFor(), db, SECRET, "generic", NOW);
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { accepted: true, duplicate: false, eventId: SUB_EVENT.id });
  const insert = db.calls.find((call) => call.sql?.includes("INSERT INTO billing_provider_events"));
  assert.equal(insert.args[2], SUB_EVENT.id);
  assert.equal(insert.args[3], SUB_EVENT.tenantId);
  assert.equal(insert.args[5].length, 64);
  assert.equal(JSON.stringify(insert.args).includes(SECRET), false);
  assert.equal(JSON.stringify(insert.args).includes(JSON.stringify(SUB_EVENT.data)), false);
});

test("valid signed invoice webhook writes an invoice snapshot and marks event applied", async () => {
  const db = dbMock();
  const response = await handleBillingWebhook(await requestFor(INVOICE_EVENT), db, SECRET, "generic", NOW);
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { accepted: true, duplicate: false, eventId: INVOICE_EVENT.id });
  assert.ok(db.calls.some((call) => call.sql.includes("INSERT INTO billing_invoices")));
  assert.ok(db.calls.some((call) => call.sql.includes("UPDATE billing_provider_events SET status='applied'")));
});

test("exact signed replay is idempotent and changed digest or tenant conflicts", async () => {
  const body = JSON.stringify(SUB_EVENT);
  const digestBytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)));
  const digest = Array.from(digestBytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const replay = dbMock({ insertChanges: 0, prior: { tenant_id: "tenant-1", payload_digest: digest, status: "applied" } });
  const replayResponse = await handleBillingWebhook(await requestFor(), replay, SECRET, "generic", NOW);
  assert.equal(replayResponse.status, 200);
  assert.equal((await replayResponse.json()).duplicate, true);

  const conflict = dbMock({ insertChanges: 0, prior: { tenant_id: "tenant-2", payload_digest: "f".repeat(64), status: "applied" } });
  const conflictResponse = await handleBillingWebhook(await requestFor(), conflict, SECRET, "generic", NOW);
  assert.equal(conflictResponse.status, 409);
});

test("invalid signature, stale timestamp, unsupported type and unknown fields fail closed", async () => {
  const untouched = dbMock();
  assert.equal((await handleBillingWebhook(await requestFor(SUB_EVENT, NOW, "other-secret-with-at-least-32-characters"), untouched, SECRET, "generic", NOW)).status, 401);
  assert.equal((await handleBillingWebhook(await requestFor(SUB_EVENT, NOW - 301), untouched, SECRET, "generic", NOW)).status, 401);
  assert.equal((await handleBillingWebhook(await requestFor({ ...SUB_EVENT, type: "customer.updated" }), untouched, SECRET, "generic", NOW)).status, 400);
  assert.equal((await handleBillingWebhook(await requestFor({ ...SUB_EVENT, data: { ...SUB_EVENT.data, apiKey: "secret" } }), untouched, SECRET, "generic", NOW)).status, 400);
  assert.equal(untouched.calls.length, 0);
});

test("body bounds, provider configuration and method are enforced", async () => {
  const db = dbMock();
  const large = new Request("https://hub.example/v1/billing/webhook", { method: "POST", headers: { "content-type": "application/json" }, body: "x".repeat(65 * 1024) });
  assert.equal((await handleBillingWebhook(large, db, SECRET, "generic", NOW)).status, 413);
  assert.equal((await handleBillingWebhook(new Request("https://hub.example/v1/billing/webhook"), db, SECRET, "generic", NOW)).status, 405);
  assert.equal((await handleBillingWebhook(await requestFor(), db, "", "generic", NOW)).status, 503);
  assert.equal((await handleBillingWebhook(await requestFor(), db, SECRET, "invalid provider", NOW)).status, 503);
  assert.equal(db.calls.length, 0);
});

test("webhook application rejects missing tenant and invoice ownership conflicts", async () => {
  const noTenant = dbMock({ batchResults: [{ meta: { changes: 0 } }, { meta: { changes: 0 } }, { meta: { changes: 0 } }, { meta: { changes: 0 } }], prior: null });
  const missing = await handleBillingWebhook(await requestFor(), noTenant, SECRET, "generic", NOW);
  assert.equal(missing.status, 404);

  const invoiceConflictDb = dbMock({ invoiceChanges: 0 });
  // A zero-row invoice upsert is treated as a persistence failure unless the underlying
  // helper proves a tenant ownership conflict; the response must never claim acceptance.
  const invoiceConflict = await handleBillingWebhook(await requestFor(INVOICE_EVENT), invoiceConflictDb, SECRET, "generic", NOW);
  assert.equal(invoiceConflict.status, 503);
});
