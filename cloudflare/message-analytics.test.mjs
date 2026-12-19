import test from "node:test";
import assert from "node:assert/strict";
import { getMessageStatusSummary, getMessageCreatedDaily, getMessageDeliveryHealth } from "./message-analytics.js";

function dbMock(rows = []) {
  const calls = [];
  return { calls, prepare(sql) { return { bind(...args) { return { async all() { calls.push({ sql, args }); return { results: rows }; } }; } }; } };
}

test("message status summary is tenant-scoped and aggregate-only", async () => {
  const db = dbMock([{ status: "queued", message_count: 3, first_created_at: 10, last_created_at: 30 }]);
  const result = await getMessageStatusSummary(db, "tenant-1");
  assert.deepEqual(result.groups, [{ status: "queued", messageCount: 3, firstCreatedAt: 10, lastCreatedAt: 30 }]);
  assert.deepEqual(db.calls[0].args, ["tenant-1"]);
  assert.match(db.calls[0].sql, /WHERE tenant_id=\?/);
  assert.doesNotMatch(db.calls[0].sql, /payload_json|idempotency_key|conversation_id/i);
});

test("message daily counts are UTC grouped, tenant-fenced and half-open", async () => {
  const db = dbMock([{ day: "2026-12-19", status: "delivered", message_count: 2 }]);
  const result = await getMessageCreatedDaily(db, "tenant-1", { since: 100, until: 200 });
  assert.deepEqual(result.days, [{ day: "2026-12-19", status: "delivered", messageCount: 2 }]);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 200]);
  assert.match(db.calls[0].sql, /created_at>=\? AND created_at<\?/);
});

test("delivery health aggregates outbox status and attempts without payloads", async () => {
  const db = dbMock([{ status: "pending", outbox_count: 2, total_attempts: 3, max_attempts: 2, first_created_at: 100, last_updated_at: 180 }]);
  const result = await getMessageDeliveryHealth(db, "tenant-1", { since: 100, until: 200 });
  assert.deepEqual(result.groups[0], { status: "pending", outboxCount: 2, totalAttempts: 3, maxAttempts: 2, firstCreatedAt: 100, lastUpdatedAt: 180 });
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 200]);
  assert.match(db.calls[0].sql, /m\.tenant_id=o\.tenant_id AND m\.id=o\.message_id/);
  assert.doesNotMatch(db.calls[0].sql.split(" FROM ")[0], /payload_json|last_error|message_id/i);
});

test("message analytics reject invalid tenant and ranges before database access", async () => {
  const db = dbMock();
  await assert.rejects(() => getMessageStatusSummary(db, "bad tenant"), /tenantId/);
  await assert.rejects(() => getMessageCreatedDaily(db, "tenant-1", { since: 200, until: 100 }), /time range/);
  await assert.rejects(() => getMessageDeliveryHealth(db, "tenant-1", { since: 0, until: 367 * 86400 }), /366 days/);
  assert.equal(db.calls.length, 0);
});


test("delivery attempts daily is UTC grouped, tenant-fenced and aggregate-only", async () => {
  const { getMessageDeliveryAttemptsDaily } = await import("./message-analytics.js");
  const db = dbMock([{ day: "2026-12-19", status: "pending", outbox_count: 3, total_attempts: 5, max_attempts: 3 }]);
  const result = await getMessageDeliveryAttemptsDaily(db, "tenant-1", { since: 100, until: 200 });
  assert.deepEqual(result.days, [{ day: "2026-12-19", status: "pending", outboxCount: 3, totalAttempts: 5, maxAttempts: 3 }]);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 200]);
  assert.match(db.calls[0].sql, /strftime\('%Y-%m-%d',o\.created_at,'unixepoch'\)/);
  assert.match(db.calls[0].sql, /m\.tenant_id=\?/);
  assert.doesNotMatch(db.calls[0].sql.split(" FROM ")[0], /message_id|payload_json|last_error/i);
});

test("delivery retry summary uses deterministic attempt buckets", async () => {
  const { getMessageDeliveryRetrySummary } = await import("./message-analytics.js");
  const db = dbMock([{ status: "pending", attempt_bucket: "2-3", outbox_count: 4 }]);
  const result = await getMessageDeliveryRetrySummary(db, "tenant-1", { since: 100, until: 200 });
  assert.deepEqual(result.groups, [{ status: "pending", attemptBucket: "2-3", outboxCount: 4 }]);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 200]);
  assert.match(db.calls[0].sql, /CASE WHEN COALESCE\(o\.attempts,0\)=0/);
  assert.match(db.calls[0].sql, /ORDER BY o\.status ASC,bucket_order ASC/);
});

test("delivery age summary validates asOf before DB and caps lookback", async () => {
  const { getMessageDeliveryAgeSummary } = await import("./message-analytics.js");
  const db = dbMock([{ status: "pending", age_bucket: "1-24h", outbox_count: 2, oldest_created_at: 100, newest_created_at: 150 }]);
  const result = await getMessageDeliveryAgeSummary(db, "tenant-1", { asOf: 200 });
  assert.deepEqual(result.groups, [{ status: "pending", ageBucket: "1-24h", outboxCount: 2, oldestCreatedAt: 100, newestCreatedAt: 150 }]);
  assert.equal(result.lookbackSeconds, 366 * 86400);
  assert.equal(db.calls[0].args[6], "tenant-1");
  assert.match(db.calls[0].sql, /o\.created_at>=\? AND o\.created_at<=\?/);
  const invalid = dbMock();
  await assert.rejects(() => getMessageDeliveryAgeSummary(invalid, "tenant-1", { asOf: Number.MAX_SAFE_INTEGER + 1 }), /asOf/);
  assert.equal(invalid.calls.length, 0);
});
