import test from "node:test";
import assert from "node:assert/strict";
import { scheduleSubscriptionCancellation, handleSubscriptionLifecycleRequest } from "./subscription-lifecycle.js";

function mockDb({ prior = null, current = { id: "sub-1", status: "active", cancel_at_period_end: 0 }, results = [{ meta: { changes: 1 } }, { meta: { changes: 1 } }] } = {}) {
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
  assert.equal(db.calls.length, 5);
  assert.deepEqual(db.calls[0].args, ["tenant-1", "cancel-1"]);
  assert.deepEqual(db.calls[1].args, ["tenant-1", "sub-1"]);
  assert.match(db.calls[2].sql, /tenant_id=\? AND id=\? AND status IN/);
  assert.match(db.calls[2].sql, /cancel_at_period_end=0/);
  assert.match(db.calls[3].sql, /subscription\.cancellation_scheduled/);
  assert.match(db.calls[3].sql, /changes\(\)=1/);
  assert.match(db.calls[4].sql, /cancel_at_period_end=0.*changes\(\)=0/);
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


test("cancellation failure fence clears the flag when immutable event append affects zero rows", async () => {
  const db = mockDb({ results: [
    { meta: { changes: 1 } },
    { meta: { changes: 0 } },
    { meta: { changes: 1 } },
  ] });
  await assert.rejects(
    () => scheduleSubscriptionCancellation(db, {
      tenantId: "tenant-1", subscriptionId: "sub-1", idempotencyKey: "cancel-fence", now: 60,
    }),
    (error) => error.code === "subscription_transition_conflict",
  );
  assert.equal(db.calls.length, 5);
  assert.match(db.calls[4].sql, /SET cancel_at_period_end=0/);
  assert.match(db.calls[4].sql, /changes\(\)=0/);
  assert.deepEqual(db.calls[4].args, [60, "tenant-1", "sub-1"]);
});

test("cancellation insert failure does not leave an unsourced cancellation schedule", async () => {
  const db = mockDb({ results: [
    { meta: { changes: 0 } },
    { meta: { changes: 0 } },
    { meta: { changes: 0 } },
  ] });
  await assert.rejects(
    () => scheduleSubscriptionCancellation(db, {
      tenantId: "tenant-1", subscriptionId: "sub-1", idempotencyKey: "cancel-noop", now: 60,
    }),
    (error) => error.code === "subscription_transition_conflict",
  );
  assert.match(db.calls[4].sql, /changes\(\)=0/);
});
