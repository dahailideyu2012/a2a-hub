import test from "node:test";
import assert from "node:assert/strict";
import { getMessageDeliveryRetryBuckets, getMessageDeliveryActivityDaily, getMessageDeliveryAgeSummary } from "./message-delivery-analytics.js";
function dbMock(rows = []) {
  const calls = [];
  return { calls, prepare(sql) { return { bind(...args) { return { async all() { calls.push({ sql, args }); return { results: rows }; } }; } }; } };
}
test("delivery retry buckets are tenant-fenced, deterministic and aggregate-only", async () => {
  const db = dbMock([{ status: "pending", retry_bucket: "2-3", outbox_count: 4, total_attempts: 9, first_created_at: 10, last_updated_at: 30 }]);
  const result = await getMessageDeliveryRetryBuckets(db, "tenant-1", { since: 100, until: 200 });
  assert.deepEqual(result.groups, [{ status: "pending", retryBucket: "2-3", outboxCount: 4, totalAttempts: 9, firstCreatedAt: 10, lastUpdatedAt: 30 }]);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 200]);
  assert.match(db.calls[0].sql, /m\.tenant_id=o\.tenant_id AND m\.id=o\.message_id/);
  assert.match(db.calls[0].sql, /o\.created_at>=\? AND o\.created_at</);
  assert.doesNotMatch(db.calls[0].sql.split(" FROM ")[0], /payload|last_error|message_id|idempotency_key/i);
});
test("delivery activity is grouped by UTC update day and status", async () => {
  const db = dbMock([{ day: "2026-12-19", status: "delivered", outbox_count: 2, total_attempts: 3, max_attempts: 2 }]);
  const result = await getMessageDeliveryActivityDaily(db, "tenant-1", { since: 100, until: 200 });
  assert.deepEqual(result.days, [{ day: "2026-12-19", status: "delivered", outboxCount: 2, totalAttempts: 3, maxAttempts: 2 }]);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 200]);
  assert.match(db.calls[0].sql, /o\.updated_at>=\? AND o\.updated_at</);
});
test("delivery age summary uses a bounded UTC asOf and tenant-fenced aggregate projection", async () => {
  const db = dbMock([{ status: "pending", age_bucket: "1-24h", outbox_count: 3, first_created_at: 10, last_created_at: 20 }]);
  const asOf = 1000000;
  const result = await getMessageDeliveryAgeSummary(db, "tenant-1", { asOf });
  assert.deepEqual(result.groups, [{ status: "pending", ageBucket: "1-24h", outboxCount: 3, firstCreatedAt: 10, lastCreatedAt: 20 }]);
  assert.deepEqual(db.calls[0].args, [asOf - 3600, asOf - 86400, asOf - 7 * 86400, "tenant-1", asOf]);
  assert.match(db.calls[0].sql, /WHERE m\.tenant_id=\?/);
});
test("delivery analytics reject invalid tenant, range and asOf before DB access", async () => {
  const db = dbMock();
  await assert.rejects(() => getMessageDeliveryRetryBuckets(db, "bad tenant", { since: 1, until: 2 }), /tenantId/);
  await assert.rejects(() => getMessageDeliveryActivityDaily(db, "tenant-1", { since: 2, until: 1 }), /range/);
  await assert.rejects(() => getMessageDeliveryAgeSummary(db, "tenant-1", { asOf: 1 }), /asOf/);
  assert.equal(db.calls.length, 0);
});
