import test from "node:test";
import assert from "node:assert/strict";
import {
  getMessageConversationVolumeDaily, getMessageRecipientCoverageSummary, getMessageRecordUpdateLatencyDaily,
} from "./message-conversation-analytics.js";
import { TOOL_DEFINITIONS } from "./mcp-server.js";

function dbMock(rows = []) {
  const calls = [];
  return { calls, prepare(sql) { return { bind(...args) { return { async all() { calls.push({ sql, args }); return { results: rows }; } }; } }; } };
}

test("conversation volume groups messages and distinct conversations by UTC day/status", async () => {
  const db = dbMock([{ day: "2026-12-20", status: "sent", message_count: 5, conversation_count: 2 }]);
  const result = await getMessageConversationVolumeDaily(db, "tenant-1", { since: 100, until: 200 });
  assert.deepEqual(result.days, [{ day: "2026-12-20", status: "sent", messageCount: 5, conversationCount: 2 }]);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 200]);
  assert.match(db.calls[0].sql, /COUNT\(DISTINCT conversation_id\)/);
  assert.match(db.calls[0].sql, /created_at>=\? AND created_at<\?/);
  assert.match(db.calls[0].sql, /tenant_id=\?/);
});

test("recipient coverage groups directed and broadcast messages without identifiers", async () => {
  const db = dbMock([{ status: "sent", recipient_mode: "directed", message_count: 3, conversation_count: 2 }]);
  const result = await getMessageRecipientCoverageSummary(db, "tenant-1", { since: 10, until: 20 });
  assert.equal(result.groups[0].recipientMode, "directed");
  assert.equal(result.groups[0].messageCount, 3);
  assert.match(db.calls[0].sql, /recipient_agent_id IS NULL/);
  assert.doesNotMatch(db.calls[0].sql.split(" FROM ")[0], /sender_agent_id|recipient_agent_id AS|conversation_id AS/i);
});

test("record update latency excludes negative durations and is not described as delivery latency", async () => {
  const db = dbMock([{ day: "2026-12-20", status: "processed", message_count: 2, average_seconds: 4, minimum_seconds: 2, maximum_seconds: 6 }]);
  const result = await getMessageRecordUpdateLatencyDaily(db, "tenant-1", { since: 100, until: 200 });
  assert.equal(result.days[0].averageSeconds, 4);
  assert.match(db.calls[0].sql, /updated_at>=created_at/);
  assert.match(db.calls[0].sql, /updated_at>=\? AND updated_at<\?/);
});

test("conversation analytics reject invalid tenant and ranges before database access", async () => {
  const db = dbMock();
  await assert.rejects(() => getMessageConversationVolumeDaily(db, "bad tenant", { since: 0, until: 1 }), /tenantId/);
  await assert.rejects(() => getMessageRecipientCoverageSummary(db, "tenant-1", { since: 20, until: 10 }), /range/);
  await assert.rejects(() => getMessageRecordUpdateLatencyDaily(db, "tenant-1", { since: 0, until: 367 * 86400 }), /366 days/);
  assert.equal(db.calls.length, 0);
});

test("MCP exposes three strict messages:read conversation analytics tools", () => {
  const expected = [
    ["messages.conversation_volume_daily", "getMessageConversationVolumeDaily"],
    ["messages.recipient_coverage_summary", "getMessageRecipientCoverageSummary"],
    ["messages.record_update_latency_daily", "getMessageRecordUpdateLatencyDaily"],
  ];
  for (const [name, service] of expected) {
    const matches = TOOL_DEFINITIONS.filter(tool => tool.name === name);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].service, service);
    assert.equal(matches[0].scope, "messages:read");
    assert.equal(matches[0].inputSchema.additionalProperties, false);
  }
});
