import test from "node:test";
import assert from "node:assert/strict";
import { enqueueDelivery, dispatchOutbox, handleDeliveryQueue, outboxHealth, MAX_ATTEMPTS } from "./delivery-queue.js";

function mockDb(rows = []) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async run() { calls.push({ sql, args }); return { success: true }; },
            async all() { calls.push({ sql, args }); return { results: rows }; },
            async first() { calls.push({ sql, args }); return { pending: 2, dead: 1, next_due: 123 }; },
          };
        },
      };
    },
  };
}

test("enqueue writes one tenant-scoped outbox item and bounds payload", async () => {
  const db = mockDb();
  const result = await enqueueDelivery(db, {
    tenantId: "tenant-1", messageId: "msg-1", outboxId: "out-1", payload: { text: "hello" },
  }, 100);
  assert.equal(result.status, "pending");
  assert.match(db.calls[0].sql, /ON CONFLICT\(tenant_id, message_id\) DO NOTHING/);
  assert.deepEqual(db.calls[0].args.slice(0, 4), ["out-1", "tenant-1", "msg-1", '{"text":"hello"}']);
});

test("enqueue rejects non-object and oversized payloads", async () => {
  const db = mockDb();
  await assert.rejects(() => enqueueDelivery(db, { tenantId: "t", messageId: "m", payload: [] }), /payload/);
  await assert.rejects(() => enqueueDelivery(db, { tenantId: "t", messageId: "m", payload: { data: "x".repeat(270000) } }), /256 KiB/);
});

test("dispatch marks sent rows and returns a bounded summary", async () => {
  const db = mockDb([{ id: "o1", tenant_id: "t1", message_id: "m1", payload_json: '{"ok":true}', attempts: 0 }]);
  const sent = [];
  const result = await dispatchOutbox(db, { async send(value) { sent.push(value); } }, { now: 100, limit: 10 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].messageId, "m1");
  assert.equal(result.results[0].status, "dispatched");
  assert.match(db.calls.at(-1).sql, /status='dispatching'/);
});

test("dispatch schedules exponential retry on queue failure", async () => {
  const db = mockDb([{ id: "o2", tenant_id: "t1", message_id: "m2", payload_json: '{}', attempts: 1 }]);
  const result = await dispatchOutbox(db, { async send() { throw new Error("queue down"); } }, { now: 100 });
  assert.equal(result.results[0].status, "retry");
  assert.equal(result.results[0].retryAt, 104);
  assert.equal(db.calls.at(-1).args[0], "pending");
});

test("dispatch dead-letters after max attempts", async () => {
  const db = mockDb([{ id: "o3", tenant_id: "t1", message_id: "m3", payload_json: '{}', attempts: MAX_ATTEMPTS - 1 }]);
  const result = await dispatchOutbox(db, { async send() { throw new Error("queue down"); } }, { now: 100 });
  assert.equal(result.results[0].status, "dead");
  assert.equal(db.calls.at(-1).args[0], "dead");
});

test("queue consumer retries when service binding missing and acknowledges 2xx", async () => {
  let acked = 0, retried = 0;
  const msg = { body: { id: "m1" }, ack() { acked++; }, retry() { retried++; } };
  await handleDeliveryQueue({ messages: [msg] }, {});
  assert.equal(retried, 1);
  const ok = { body: { id: "m2" }, ack() { acked++; }, retry() { retried++; } };
  await handleDeliveryQueue({ messages: [ok] }, { DELIVERY_HANDLER: { async fetch() { return new Response(null, { status: 202 }); } } });
  assert.equal(acked, 1);
});

test("queue consumer retries on non-2xx and thrown errors", async () => {
  let retried = 0;
  const make = () => ({ body: {}, ack() {}, retry() { retried++; } });
  await handleDeliveryQueue({ messages: [make(), make()] }, { DELIVERY_HANDLER: { async fetch() { throw new Error("down"); } } });
  assert.equal(retried, 2);
});

test("outbox health exposes only aggregate operational counts", async () => {
  const health = await outboxHealth(mockDb(), 200);
  assert.deepEqual(health, { pending: 2, dead: 1, nextDueAt: 123, checkedAt: 200 });
});
