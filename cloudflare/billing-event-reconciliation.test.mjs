import test from "node:test";
import assert from "node:assert/strict";
import { applyOrderedBillingEvent, reconcileBillingLedger } from "./billing-event-reconciliation.js";

function dbMock({ insert = 1, update = 1, found = { provider: "stripe" }, prior = null, rows = [] } = {}) {
  const calls = [];
  const bindings = [];
  return {
    calls,
    bindings,
    prepare(sql) {
      return {
        bind(...args) {
          bindings.push({ sql, args });
          return {
            async first() {
              calls.push({ sql, args });
              return sql.includes("FROM billing_event_ordering") ? prior : found;
            },
            async all() { calls.push({ sql, args }); return { results: rows }; },
          };
        },
      };
    },
    async batch() {
      calls.push({ batch: 2 });
      return [{ meta: { changes: insert } }, { meta: { changes: update } }];
    },
  };
}

const event = {
  tenantId: "tenant-1", subscriptionId: "sub-1", provider: "stripe",
  eventId: "evt-1", status: "active", providerCreatedAt: 100,
  type: "subscription.updated", payloadDigest: "a".repeat(64),
};

test("ordered ledger and subscription snapshot are committed in one D1 batch", async () => {
  const db = dbMock();
  const result = await applyOrderedBillingEvent(db, event, 120);
  assert.equal(result.applied, true);
  assert.equal(db.calls[0].batch, 2);
  assert.match(db.bindings[1].sql, /WHERE tenant_id=\? AND id=\? AND provider=\?/);
  assert.equal(db.bindings[1].args[8], "stripe");
});

test("snapshot ordering uses provider event watermark, never local updated_at", async () => {
  const db = dbMock();
  await applyOrderedBillingEvent(db, event, 120);
  const update = db.bindings[1];
  assert.match(update.sql, /NOT EXISTS\(SELECT 1 FROM billing_event_ordering newer/);
  assert.doesNotMatch(update.sql, /updated_at<=/);
  assert.equal(update.args[17], 100);
  assert.equal(update.args[20], "evt-1");
  assert.match(update.sql, /newer\.provider=\?/);
});

test("same event ID and same digest is idempotent; changed content is a conflict", async () => {
  const same = dbMock({ insert: 0, prior: { tenant_id: "tenant-1", subscription_id: "sub-1", payload_digest: "a".repeat(64) } });
  assert.equal((await applyOrderedBillingEvent(same, event, 120)).duplicate, true);
  const changed = dbMock({ insert: 0, prior: { tenant_id: "tenant-1", subscription_id: "sub-1", payload_digest: "b".repeat(64) } });
  assert.equal((await applyOrderedBillingEvent(changed, event, 120)).reason, "provider_event_conflict");
});

test("older provider event cannot overwrite a newer snapshot", async () => {
  const result = await applyOrderedBillingEvent(dbMock({ update: 0 }), event, 120);
  assert.equal(result.stale, true);
  assert.equal(result.reason, "stale_provider_event");
});

test("provider mismatch cannot update a subscription belonging to another provider", async () => {
  const result = await applyOrderedBillingEvent(dbMock({ update: 0, found: { provider: "stripe" } }), { ...event, provider: "paypal", eventId: "evt-paypal" }, 120);
  assert.equal(result.conflict, true);
  assert.equal(result.reason, "subscription_provider_mismatch");
});

test("events from a mismatched provider cannot block the real provider event watermark", async () => {
  const db = dbMock({ update: 1 });
  const result = await applyOrderedBillingEvent(db, event, 130);
  assert.equal(result.applied, true);
  assert.match(db.bindings[1].sql, /newer\.provider=\?/);
});

test("reconciliation is tenant-scoped and bounded", async () => {
  const db = dbMock({ rows: [{ provider: "stripe", provider_event_id: "evt", subscription_id: "sub", provider_created_at: 1, received_at: 2, current_status: "active", subscription_updated_at: 3, likely_superseded: 1 }] });
  const result = await reconcileBillingLedger(db, { tenantId: "tenant-1", limit: 10 });
  assert.equal(result[0].likelySuperseded, true);
  assert.equal(db.calls[0].args[0], "tenant-1");
});

test("rejects malformed provider timestamps, digest and reconciliation bounds", async () => {
  await assert.rejects(() => applyOrderedBillingEvent(dbMock(), { ...event, providerCreatedAt: Number.NaN }, 120), /fields invalid/);
  await assert.rejects(() => applyOrderedBillingEvent(dbMock(), { ...event, payloadDigest: "bad" }, 120), /SHA-256/);
  await assert.rejects(() => reconcileBillingLedger(dbMock(), { tenantId: "tenant-1", limit: 501 }), /filters invalid/);
});
