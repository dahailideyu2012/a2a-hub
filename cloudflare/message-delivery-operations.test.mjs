import test from "node:test";
import assert from "node:assert/strict";
import { getMessageDeliveryAgeSummary, getMessageDeliveryRetryBuckets, getMessageDeliveryUpdatesDaily } from "./message-delivery-operations.js";
import { TOOL_DEFINITIONS } from "./mcp-server.js";

function dbMock(rows = []) {
  const calls = [];
  return { calls, prepare(sql) { return { bind(...args) { return { async all() { calls.push({ sql, args }); return { results: rows }; } }; } }; } };
}

test("delivery age summary uses bounded asOf buckets and tenant fence", async () => {
  const db = dbMock([{ status: "pending", age_bucket: "1-7d", outbox_count: 3, maximum_age_seconds: 200000 }]);
  const result = await getMessageDeliveryAgeSummary(db, "tenant-1", { asOf: 500000 });
  assert.deepEqual(result.groups, [{ status: "pending", ageBucket: "1-7d", outboxCount: 3, maximumAgeSeconds: 200000 }]);
  assert.deepEqual(db.calls[0].args, [500000, 500000, 500000, 500000, "tenant-1", 500000, 500000 - 366 * 86400]);
  assert.match(db.calls[0].sql, /tenant_id=\?/);
  assert.match(db.calls[0].sql, /created_at<=\? AND created_at>=\?/);
  assert.doesNotMatch(db.calls[0].sql.split(" FROM ")[0], /message_id|payload|last_error/i);
});

test("retry buckets normalize null attempts and have deterministic ordering", async () => {
  const db = dbMock([{ status: "pending", attempt_bucket: "0", outbox_count: 2, total_attempts: 0, maximum_attempts: 0 }]);
  const result = await getMessageDeliveryRetryBuckets(db, "tenant-1", { since: 100, until: 200 });
  assert.equal(result.groups[0].attemptBucket, "0");
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 200]);
  assert.match(db.calls[0].sql, /COALESCE\(attempts,0\)/);
  assert.match(db.calls[0].sql, /created_at>=\? AND created_at<\?/);
});

test("delivery outbox updates are grouped by UTC day and status", async () => {
  const db = dbMock([{ day: "2026-12-20", status: "delivered", outbox_count: 2, first_updated_at: 100, last_updated_at: 180 }]);
  const result = await getMessageDeliveryUpdatesDaily(db, "tenant-1", { since: 100, until: 200 });
  assert.deepEqual(result.days[0], { day: "2026-12-20", status: "delivered", outboxCount: 2, firstUpdatedAt: 100, lastUpdatedAt: 180 });
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 200]);
  assert.match(db.calls[0].sql, /strftime\('%Y-%m-%d',updated_at,'unixepoch'\)/);
});

test("message delivery operations reject invalid tenant/ranges/asOf before database access", async () => {
  const db = dbMock();
  await assert.rejects(() => getMessageDeliveryAgeSummary(db, "bad tenant", { asOf: 100 }), /tenantId/);
  await assert.rejects(() => getMessageDeliveryAgeSummary(db, "tenant-1", { asOf: -1 }), /asOf/);
  await assert.rejects(() => getMessageDeliveryRetryBuckets(db, "tenant-1", { since: 200, until: 100 }), /range/);
  await assert.rejects(() => getMessageDeliveryUpdatesDaily(db, "tenant-1", { since: 0, until: 367 * 86400 }), /366 days/);
  assert.equal(db.calls.length, 0);
});

test("MCP exposes all three delivery operations with strict schemas and messages:read", () => {
  const expected = [
    ["messages.delivery_age_summary", "getMessageDeliveryAgeSummary"],
    ["messages.delivery_retry_buckets", "getMessageDeliveryRetryBuckets"],
    ["messages.delivery_updates_daily", "getMessageDeliveryUpdatesDaily"],
  ];
  for (const [name, service] of expected) {
    const matches = TOOL_DEFINITIONS.filter(tool => tool.name === name);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].service, service);
    assert.equal(matches[0].scope, "messages:read");
    assert.equal(matches[0].inputSchema.additionalProperties, false);
  }
});
