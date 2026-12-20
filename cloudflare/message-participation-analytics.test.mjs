import test from "node:test";
import assert from "node:assert/strict";
import {
  getMessageSenderActivityDaily, getMessageConversationSizeBuckets, getMessageParticipantReachSummary,
} from "./message-participation-analytics.js";
import { TOOL_DEFINITIONS } from "./mcp-server.js";

function dbMock(rows = [], first = null) {
  const calls = [];
  return { calls, prepare(sql) { return { bind(...args) { return {
    async all() { calls.push({ sql, args, method: "all" }); return { results: rows }; },
    async first() { calls.push({ sql, args, method: "first" }); return first; },
  }; } }; } };
}

test("sender activity groups by UTC day/status and returns distinct sender counts only", async () => {
  const db = dbMock([{ day: "2026-12-20", status: "queued", message_count: 4, sender_count: 2 }]);
  const result = await getMessageSenderActivityDaily(db, "tenant-1", { since: 100, until: 200 });
  assert.deepEqual(result.days, [{ day: "2026-12-20", status: "queued", messageCount: 4, senderCount: 2 }]);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 200]);
  assert.match(db.calls[0].sql, /COUNT\(DISTINCT sender_agent_id\)/);
  assert.match(db.calls[0].sql, /tenant_id=\?/);
  assert.match(db.calls[0].sql, /created_at>=\? AND created_at<\?/);
});

test("conversation size buckets aggregate per-conversation counts without returning identifiers", async () => {
  const db = dbMock([{ size_bucket: "2-5", conversation_count: 3, message_count: 9 }]);
  const result = await getMessageConversationSizeBuckets(db, "tenant-1", { since: 10, until: 20 });
  assert.deepEqual(result.buckets, [{ sizeBucket: "2-5", conversationCount: 3, messageCount: 9 }]);
  assert.match(db.calls[0].sql, /GROUP BY conversation_id/);
  assert.match(db.calls[0].sql, /GROUP BY size_bucket/);
  assert.doesNotMatch(db.calls[0].sql.split(" FROM (")[0], /conversation_id/);
});

test("participant reach returns aggregate sender/recipient/conversation counts only", async () => {
  const db = dbMock([], { message_count: 8, conversation_count: 3, unique_senders: 2, unique_directed_recipients: 4, broadcast_messages: 1 });
  const result = await getMessageParticipantReachSummary(db, "tenant-1", { since: 10, until: 20 });
  assert.deepEqual(result.summary, { messageCount: 8, conversationCount: 3, uniqueSenders: 2, uniqueDirectedRecipients: 4, broadcastMessages: 1 });
  assert.deepEqual(db.calls[0].args, ["tenant-1", 10, 20]);
  assert.match(db.calls[0].sql, /COUNT\(DISTINCT sender_agent_id\)/);
  assert.match(db.calls[0].sql, /COUNT\(DISTINCT recipient_agent_id\)/);
  assert.doesNotMatch(db.calls[0].sql.split(" FROM ")[0], /sender_agent_id AS|recipient_agent_id AS|conversation_id AS/i);
});

test("participation analytics reject invalid tenant/ranges before database access", async () => {
  const db = dbMock();
  await assert.rejects(() => getMessageSenderActivityDaily(db, "bad tenant", { since: 0, until: 1 }), /tenantId/);
  await assert.rejects(() => getMessageConversationSizeBuckets(db, "tenant-1", { since: 2, until: 1 }), /range/);
  await assert.rejects(() => getMessageParticipantReachSummary(db, "tenant-1", { since: 0, until: 367 * 86400 }), /366 days/);
  assert.equal(db.calls.length, 0);
});

test("MCP exposes three strict messages:read participation analytics tools", () => {
  const expected = [
    ["messages.sender_activity_daily", "getMessageSenderActivityDaily"],
    ["messages.conversation_size_buckets", "getMessageConversationSizeBuckets"],
    ["messages.participant_reach_summary", "getMessageParticipantReachSummary"],
  ];
  for (const [name, service] of expected) {
    const matches = TOOL_DEFINITIONS.filter(tool => tool.name === name);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].service, service);
    assert.equal(matches[0].scope, "messages:read");
    assert.equal(matches[0].inputSchema.additionalProperties, false);
  }
});
