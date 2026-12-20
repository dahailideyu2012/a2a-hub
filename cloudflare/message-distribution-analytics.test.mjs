import test from "node:test";
import assert from "node:assert/strict";
import {
  getMessageHourlyVolume, getMessageSenderLoadBuckets, getMessageRecipientLoadBuckets,
} from "./message-distribution-analytics.js";
import { TOOL_DEFINITIONS } from "./mcp-server.js";

function dbMock(rows = []) {
  const calls = [];
  return { calls, prepare(sql) { return { bind(...args) { return {
    async all() { calls.push({ sql, args }); return { results: rows }; },
  }; } }; } };
}

test("hourly volume groups by UTC hour and status with tenant and half-open range fences", async () => {
  const db = dbMock([{ hour: "2026-12-20T14:00:00Z", status: "sent", message_count: 5, conversation_count: 2 }]);
  const result = await getMessageHourlyVolume(db, "tenant-1", { since: 10, until: 20 });
  assert.deepEqual(result.hours, [{ hour: "2026-12-20T14:00:00Z", status: "sent", messageCount: 5, conversationCount: 2 }]);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 10, 20]);
  assert.match(db.calls[0].sql, /strftime\('%Y-%m-%dT%H:00:00Z'/);
  assert.match(db.calls[0].sql, /tenant_id=\?/);
  assert.match(db.calls[0].sql, /created_at>=\? AND created_at<\?/);
});

test("sender load buckets aggregate per sender without returning sender identifiers", async () => {
  const db = dbMock([{ size_bucket: "2-5", sender_count: 3, message_count: 9 }]);
  const result = await getMessageSenderLoadBuckets(db, "tenant-1", { since: 1, until: 2 });
  assert.deepEqual(result.buckets, [{ sizeBucket: "2-5", senderCount: 3, messageCount: 9 }]);
  assert.match(db.calls[0].sql, /sender_agent_id IS NOT NULL/);
  assert.match(db.calls[0].sql, /GROUP BY sender_agent_id/);
  assert.doesNotMatch(db.calls[0].sql.split(" FROM (")[0], /sender_agent_id/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 1, 2]);
});

test("recipient load buckets include directed recipients only and expose aggregates only", async () => {
  const db = dbMock([{ size_bucket: "21+", recipient_count: 1, message_count: 24 }]);
  const result = await getMessageRecipientLoadBuckets(db, "tenant-1", { since: 1, until: 2 });
  assert.deepEqual(result.buckets, [{ sizeBucket: "21+", recipientCount: 1, messageCount: 24 }]);
  assert.match(db.calls[0].sql, /recipient_agent_id IS NOT NULL/);
  assert.match(db.calls[0].sql, /GROUP BY recipient_agent_id/);
  assert.doesNotMatch(db.calls[0].sql.split(" FROM (")[0], /recipient_agent_id/);
});

test("message distribution analytics reject invalid ranges before database access", async () => {
  const db = dbMock();
  await assert.rejects(() => getMessageHourlyVolume(db, "bad tenant", { since: 0, until: 1 }), /tenantId/);
  await assert.rejects(() => getMessageSenderLoadBuckets(db, "tenant-1", { since: 2, until: 1 }), /range/);
  await assert.rejects(() => getMessageRecipientLoadBuckets(db, "tenant-1", { since: 0, until: 367 * 86400 }), /366 days/);
  assert.equal(db.calls.length, 0);
});

test("MCP exposes three strict messages:read distribution analytics tools", () => {
  const expected = [
    ["messages.hourly_volume", "getMessageHourlyVolume"],
    ["messages.sender_load_buckets", "getMessageSenderLoadBuckets"],
    ["messages.recipient_load_buckets", "getMessageRecipientLoadBuckets"],
  ];
  for (const [name, service] of expected) {
    const matches = TOOL_DEFINITIONS.filter(tool => tool.name === name);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].service, service);
    assert.equal(matches[0].scope, "messages:read");
    assert.equal(matches[0].inputSchema.additionalProperties, false);
  }
});
