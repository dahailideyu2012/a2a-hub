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
