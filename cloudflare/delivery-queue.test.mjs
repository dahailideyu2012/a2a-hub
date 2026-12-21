import test from "node:test";
import assert from "node:assert/strict";
import { enqueueDelivery, dispatchOutbox, handleDeliveryQueue, outboxHealth, MAX_ATTEMPTS } from "./delivery-queue.js";

function deliveryAuditDb(messageStatus = "queued", existingAttempt = null, batchError = null) {
  const calls = [];
  let insertedAttempt = false;
  return {
    calls,
    prepare(sql) {
      const statement = {
        sql,
        args: [],
        bind(...args) { this.args = args; return this; },
        async first() {
          calls.push({sql,args:this.args});
          if (sql.includes("FROM messages")) return {status: messageStatus};
          if (sql.includes("FROM delivery_attempts")) return existingAttempt || (insertedAttempt ? {status:"started"} : null);
          return null;
        },
        async run() {
          calls.push({sql,args:this.args});
          if (sql.includes("INSERT OR IGNORE INTO delivery_attempts")) insertedAttempt = true;
          return {meta:{changes:1}};
        },
      };
      return statement;
    },
    async batch(statements) {
      calls.push({batch:statements.length, statements:statements.map(s=>({sql:s.sql,args:s.args}))});
      if (batchError) throw batchError;
      return statements.map(()=>({meta:{changes:1}}));
    },
  };
}
function mockDb(rows = [], existingOutbox = { id: "out-1", payload_json: '{"text":"hello"}', status: "pending" }, runChanges = 1) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      const statement = {
        sql,
        args: [],
        bind(...args) { this.args = args; return this; },
        async run() { calls.push({ sql, args: this.args }); return { success: true, meta: { changes: runChanges } }; },
        async all() {
          calls.push({ sql, args: this.args });
          return { results: rows.map((row) => sql.startsWith("UPDATE delivery_outbox") && sql.includes("RETURNING")
            ? { ...row, attempts: Number(row.attempts || 0) + 1, lease_token: row.lease_token || "lease-token" } : row) };
        },
        async first() {
          calls.push({ sql, args: this.args });
          if (sql.includes("FROM delivery_outbox WHERE tenant_id=? AND message_id=?")) return existingOutbox;
          return { pending: 2, dead: 1, next_due: 123 };
        },
      };
      return statement;
    },
  };
}

test("enqueue writes one tenant-scoped outbox item and bounds payload", async () => {
  const db = mockDb();
  const result = await enqueueDelivery(db, {
    tenantId: "tenant-1", messageId: "msg-1", outboxId: "out-1", payload: { text: "hello" },
  }, 100);
  assert.equal(result.status, "pending");
  assert.equal(result.outboxId, "out-1");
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
  assert.match(db.calls[0].sql, /lease_token=lower\(hex\(randomblob\(16\)\)\)/);
  assert.match(db.calls.at(-1).sql, /status='dispatching' AND lease_token=\?/);
  assert.equal(db.calls.at(-1).args.at(-1), "lease-token");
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

test("delivery consumer fails closed when D1 audit binding is missing", async () => {
  let retried = 0;
  await handleDeliveryQueue({ messages: [{ body: {}, retry() { retried++; }, ack() {} }] }, {
    DELIVERY_HANDLER: { async fetch() { return new Response(null, { status: 202 }); } },
  });
  assert.equal(retried, 1);
});

test("delivery consumer records a successful attempt and marks the message delivered", async () => {
  const db = deliveryAuditDb();
  let acked = 0;
  let captured;
  await handleDeliveryQueue({ messages: [{ body: { tenantId: "t1", messageId: "m1" }, attempts: 1, ack() { acked++; }, retry() {} }] }, {
    A2A_HUB_DB: db,
    DELIVERY_HANDLER: { async fetch(request) { captured = request; return new Response(null, { status: 202 }); } },
  });
  assert.equal(acked, 1);
  assert.equal(db.calls.some(x => x.sql?.includes("INSERT OR IGNORE INTO delivery_attempts")), true);
  assert.equal(db.calls.some(x => x.batch === 2 && x.statements.some(s => s.sql.includes("UPDATE messages SET status='delivered'"))), true);
  assert.equal(db.calls.some(x => x.batch === 2 && x.statements.some(s => s.sql.includes("UPDATE delivery_attempts SET status=?") && s.args[0] === "succeeded")), true);
  assert.equal(captured.headers.get("idempotency-key"), "m1");
  assert.equal(captured.headers.get("x-a2a-tenant-id"), "t1");
});

test("delivery consumer retries transient handler failures and records retryable outcome", async () => {
  const db = deliveryAuditDb();
  let retried = 0;
  await handleDeliveryQueue({ messages: [{ body: { tenantId: "t1", messageId: "m2" }, attempts: 2, ack() {}, retry() { retried++; } }] }, {
    A2A_HUB_DB: db,
    DELIVERY_HANDLER: { async fetch() { return new Response("busy", { status: 503 }); } },
  });
  assert.equal(retried, 1);
  assert.equal(db.calls.some(x => x.batch === 1 && x.statements.some(s => s.sql.includes("UPDATE delivery_attempts SET status=?") && s.args[0] === "retryable_failure")), true);
});

test("delivery consumer does not redeliver messages already terminal in D1", async () => {
  const db = deliveryAuditDb("delivered");
  let acked = 0;
  let invoked = 0;
  await handleDeliveryQueue({ messages: [{ body: { tenantId: "t1", messageId: "m3" }, attempts: 2, ack() { acked++; }, retry() {} }] }, {
    A2A_HUB_DB: db,
    DELIVERY_HANDLER: { async fetch() { invoked++; return new Response(null, { status: 202 }); } },
  });
  assert.equal(acked, 1);
  assert.equal(invoked, 0);
});

test("queue consumer retries on non-2xx and thrown errors", async () => {
  let retried = 0;
  const make = () => ({ body: {}, ack() {}, retry() { retried++; } });
  await handleDeliveryQueue({ messages: [
    { ...make(), body: { tenantId: "t1", messageId: "m4" }, attempts: 1 },
    { ...make(), body: { tenantId: "t1", messageId: "m5" }, attempts: 1 },
  ] }, { A2A_HUB_DB: deliveryAuditDb(), DELIVERY_HANDLER: { async fetch() { throw new Error("down"); } } });
  assert.equal(retried, 2);
});

test("outbox health exposes only aggregate operational counts", async () => {
  const health = await outboxHealth(mockDb(), 200);
  assert.deepEqual(health, { pending: 2, dead: 1, nextDueAt: 123, checkedAt: 200 });
});

test("enqueue returns the persisted id on duplicate and rejects payload mismatch", async () => {
  const duplicate = mockDb([], { id: "original-outbox", payload_json: '{"text":"hello"}', status: "dispatched" });
  const replay = await enqueueDelivery(duplicate, { tenantId: "tenant-1", messageId: "msg-1", outboxId: "new-id", payload: { text: "hello" } }, 200);
  assert.equal(replay.outboxId, "original-outbox");
  assert.equal(replay.status, "dispatched");
  const conflict = mockDb([], { id: "original-outbox", payload_json: '{"text":"different"}', status: "pending" });
  await assert.rejects(() => enqueueDelivery(conflict, { tenantId: "tenant-1", messageId: "msg-1", payload: { text: "hello" } }, 200), (error) => error.code === "idempotency_conflict");
});

test("delivery queue consumer cancels handler response body before ack", async () => {
  let canceled = 0;
  let acked = 0;
  const message = { body: { tenantId: "t1", messageId: "m6" }, attempts: 1, ack() { acked++; }, retry() {} };
  await handleDeliveryQueue({ messages: [message] }, {
    A2A_HUB_DB: deliveryAuditDb(),
    DELIVERY_HANDLER: {
      async fetch() {
        const body = new ReadableStream({ cancel() { canceled++; } });
        return new Response(body, { status: 202 });
      },
    },
  });
  assert.equal(acked, 1);
  assert.equal(canceled, 1);
});


test("stale delivery dispatcher cannot finalize a lease reclaimed by another worker", async () => {
  const db = mockDb([{ id: "o4", tenant_id: "t1", message_id: "m4", payload_json: "{}", attempts: 1, lease_token: "old-token" }], undefined, 0);
  const result = await dispatchOutbox(db, { async send() {} }, { now: 500 });
  assert.equal(result.results[0].status, "lease_lost");
  assert.match(db.calls.at(-1).sql, /AND lease_token=\?/);
  assert.equal(db.calls.at(-1).args.at(-1), "old-token");
});

test("stale delivery dispatcher cannot reschedule a reclaimed lease after send failure", async () => {
  const db = mockDb([{ id: "o5", tenant_id: "t1", message_id: "m5", payload_json: "{}", attempts: 2, lease_token: "old-token" }], undefined, 0);
  const result = await dispatchOutbox(db, { async send() { throw new Error("offline"); } }, { now: 500 });
  assert.equal(result.results[0].status, "lease_lost");
  assert.match(db.calls.at(-1).sql, /AND lease_token=\?/);
  assert.equal(db.calls.at(-1).args.at(-1), "old-token");
});


test("delivery consumer permanently rejects non-retryable client errors", async () => {
  const db = deliveryAuditDb();
  let acked = 0;
  let retried = 0;
  await handleDeliveryQueue({ messages: [{ body: { tenantId: "t1", messageId: "m7" }, attempts: 1, ack() { acked++; }, retry() { retried++; } }] }, {
    A2A_HUB_DB: db,
    DELIVERY_HANDLER: { async fetch() { return new Response("bad request", { status: 400 }); } },
  });
  assert.equal(acked, 1);
  assert.equal(retried, 0);
  assert.equal(db.calls.some(x => x.batch === 2 && x.statements.some(s => s.sql.includes("UPDATE messages SET status='failed'"))), true);
});


test("enqueue rejects cyclic and non-object toJSON payloads before database access", async () => {
 const db = mockDb();
 const cyclic = {}; cyclic.self = cyclic;
 await assert.rejects(() => enqueueDelivery(db,{tenantId:"t",messageId:"m",payload:cyclic}),/JSON serializable/);
 for (const payload of [{toJSON(){return undefined;}},{toJSON(){return "scalar";}},{toJSON(){return null;}}]) {
  await assert.rejects(() => enqueueDelivery(db,{tenantId:"t",messageId:"m",payload}),/JSON object/);
 }
 assert.equal(db.calls.length,0);
});
test("enqueue measures serialized payload limits in UTF-8 bytes", async () => {
 const db = mockDb();
 await assert.rejects(() => enqueueDelivery(db,{tenantId:"t",messageId:"m",payload:{text:"界".repeat(90000)}}),/256 KiB/);
 assert.equal(db.calls.length,0);
});


test("outbox enqueue and dispatcher reject unsafe clock arithmetic before database access", async () => {
 const enqueueDb = mockDb();
 await assert.rejects(
  () => enqueueDelivery(enqueueDb,{tenantId:"t",messageId:"m",payload:{}},Number.MAX_SAFE_INTEGER),
  /retry time would exceed/
 );
 assert.equal(enqueueDb.calls.length,0);
 const dispatchDb = mockDb();
 await assert.rejects(
  () => dispatchOutbox(dispatchDb,{async send(){}},{now:Number.MAX_SAFE_INTEGER}),
  /lease\/retry time would exceed/
 );
 assert.equal(dispatchDb.calls.length,0);
});
test("outbox rejects malformed caller-supplied IDs before database access", async () => {
 const db = mockDb();
 await assert.rejects(
  () => enqueueDelivery(db,{tenantId:"t",messageId:"m",outboxId:"  ",payload:{}}),
  /outboxId/
 );
 assert.equal(db.calls.length,0);
});
