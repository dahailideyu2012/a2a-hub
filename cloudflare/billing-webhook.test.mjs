import test from "node:test";
import assert from "node:assert/strict";
import { handleBillingWebhook } from "./billing-webhook.js";

const SECRET = "test-webhook-secret-with-at-least-32-characters";
const NOW = 1_800_000_000;
const EVENT = { id: "evt_123", type: "subscription.updated", created: NOW, tenantId: "tenant-1", data: { status: "active" } };

async function signature(secret, timestamp, body) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signed = new TextEncoder().encode(timestamp + "." + body);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, signed));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
async function requestFor(event = EVENT, timestamp = NOW, secret = SECRET) {
  const body = JSON.stringify(event);
  const sig = await signature(secret, timestamp, body);
  return new Request("https://hub.example/v1/billing/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-a2a-signature": `t=${timestamp},v1=${sig}` },
    body,
  });
}
function dbMock({ existing = null, changes = 1 } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return { bind(...args) {
        return {
          async run() { calls.push({ sql, args }); return { meta: { changes } }; },
          async first() { calls.push({ sql, args }); return existing; },
        };
      }};
    },
  };
}

test("valid signed event is persisted as a digest, not raw payload", async () => {
  const db = dbMock();
  const response = await handleBillingWebhook(await requestFor(), db, SECRET, "generic", NOW);
  assert.equal(response.status, 202);
  assert.equal((await response.json()).accepted, true);
  assert.equal(db.calls.length, 1);
  assert.match(db.calls[0].sql, /ON CONFLICT\(provider,provider_event_id\) DO NOTHING/);
  assert.equal(db.calls[0].args[2], EVENT.id);
  assert.equal(db.calls[0].args[3], EVENT.tenantId);
  assert.equal(db.calls[0].args[5].length, 64);
  assert.equal(JSON.stringify(db.calls[0].args).includes("test-webhook-secret"), false);
  assert.equal(JSON.stringify(db.calls[0].args).includes('"status":"active"'), false);
});

test("invalid signature and stale timestamp are rejected before database access", async () => {
  const db = dbMock();
  const bad = await requestFor(EVENT, NOW, "another-webhook-secret-with-at-least-32-characters");
  const rejected = await handleBillingWebhook(bad, db, SECRET, "generic", NOW);
  assert.equal(rejected.status, 401);
  const stale = await handleBillingWebhook(await requestFor(EVENT, NOW - 301), db, SECRET, "generic", NOW);
  assert.equal(stale.status, 401);
  assert.equal(db.calls.length, 0);
});

test("same event replay is idempotent and changed payload conflicts", async () => {
  const body = JSON.stringify(EVENT);
  const digestBytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)));
  const digest = Array.from(digestBytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const duplicateDb = dbMock({ changes: 0, existing: { tenant_id: EVENT.tenantId, payload_digest: digest } });
  const duplicate = await handleBillingWebhook(await requestFor(), duplicateDb, SECRET, "generic", NOW);
  assert.equal(duplicate.status, 200);
  assert.equal((await duplicate.json()).duplicate, true);

  const conflictDb = dbMock({ changes: 0, existing: { tenant_id: EVENT.tenantId, payload_digest: "f".repeat(64) } });
  const conflict = await handleBillingWebhook(await requestFor(), conflictDb, SECRET, "generic", NOW);
  assert.equal(conflict.status, 409);
});

test("event shape, body size, and missing secret fail closed", async () => {
  const db = dbMock();
  const invalid = { ...EVENT, tenantId: "../other" };
  assert.equal((await handleBillingWebhook(await requestFor(invalid), db, SECRET, "generic", NOW)).status, 400);
  const largeBody = "x".repeat(65 * 1024);
  const large = new Request("https://hub.example/v1/billing/webhook", { method: "POST", body: largeBody });
  assert.equal((await handleBillingWebhook(large, db, SECRET, "generic", NOW)).status, 413);
  assert.equal((await handleBillingWebhook(await requestFor(), db, "", "generic", NOW)).status, 503);
  assert.equal(db.calls.length, 0);
});

test("signature timestamp accepts the exact five-minute boundary and rejects beyond it", async () => {
  for (const timestamp of [NOW - 300, NOW + 300]) {
    const db = dbMock();
    const response = await handleBillingWebhook(await requestFor(EVENT, timestamp), db, SECRET, "generic", NOW);
    assert.equal(response.status, 202);
  }
  const outside = await handleBillingWebhook(await requestFor(EVENT, NOW + 301), dbMock(), SECRET, "generic", NOW);
  assert.equal(outside.status, 401);
});

test("method, provider configuration and database failures fail closed", async () => {
  const db = dbMock();
  const get = new Request("https://hub.example/v1/billing/webhook", { method: "GET" });
  assert.equal((await handleBillingWebhook(get, db, SECRET, "generic", NOW)).status, 405);
  assert.equal((await handleBillingWebhook(await requestFor(), db, SECRET, "invalid provider!", NOW)).status, 503);
  const failingDb = {
    prepare() { return { bind() { return { async run() { throw new Error("db unavailable"); } }; } }; },
  };
  assert.equal((await handleBillingWebhook(await requestFor(), failingDb, SECRET, "generic", NOW)).status, 503);
  assert.equal(db.calls.length, 0);
});
