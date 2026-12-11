import test from "node:test";
import assert from "node:assert/strict";
import { previewAuditRetention, handleAuditRetentionPreviewRequest } from "./audit-retention.js";

function db(row = { eligible_count: 2, oldest_event_at: 100, newest_event_at: 199 }) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return { bind(...args) { return { async first() { calls.push({ sql, args }); return row; } }; } };
    },
  };
}

test("retention preview returns bounded tenant-scoped counts without exposing event metadata", async () => {
  const store = db();
  const result = await previewAuditRetention(store, "tenant-1", { since: 100, before: 200 }, 300);
  assert.deepEqual(result, {
    previewOnly: true,
    window: { since: 100, before: 200 },
    eligibleCount: 2,
    oldestEventAt: 100,
    newestEventAt: 199,
  });
  assert.match(store.calls[0].sql, /COUNT\(\*\).*MIN\(occurred_at\).*MAX\(occurred_at\)/);
  assert.match(store.calls[0].sql, /WHERE tenant_id=\? AND occurred_at>=\? AND occurred_at<\?/);
  assert.deepEqual(store.calls[0].args, ["tenant-1", 100, 200]);
  assert.equal(JSON.stringify(result).includes("metadata"), false);
});

test("retention preview rejects invalid, future and overlong windows before database access", async () => {
  const store = db();
  for (const window of [
    { since: -1, before: 200 }, { since: 200, before: 200 },
    { since: 1, before: 40000000 }, { since: 1, before: 301 },
    { since: 1.5, before: 200 }, { since: 1, before: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    await assert.rejects(() => previewAuditRetention(store, "tenant-1", window, 300));
  }
  await assert.rejects(() => previewAuditRetention(store, "bad tenant", { since: 100, before: 200 }, 300));
  assert.equal(store.calls.length, 0);
});

test("retention preview scope and query validation happen before database access", async () => {
  const store = db();
  const denied = await handleAuditRetentionPreviewRequest(
    new Request("https://hub/v1/audit/retention/preview?since=100&before=200"),
    store, { tenantId: "tenant-1", scopes: [] }, 300,
  );
  assert.equal(denied.status, 403);
  assert.equal(store.calls.length, 0);
  for (const query of [
    "", "?since=100", "?before=200", "?since=&before=200",
    "?since=100&before=200&before=250", "?since=100&before=200&tenantId=tenant-2",
    "?since=abc&before=200",
  ]) {
    const response = await handleAuditRetentionPreviewRequest(
      new Request("https://hub/v1/audit/retention/preview" + query),
      store, { tenantId: "tenant-1", scopes: ["audit:read"] }, 300,
    );
    assert.equal(response.status, 400, query);
  }
  assert.equal(store.calls.length, 0);
});

test("retention preview HTTP endpoint returns only a dry-run summary", async () => {
  const store = db({ eligible_count: 0, oldest_event_at: null, newest_event_at: null });
  const response = await handleAuditRetentionPreviewRequest(
    new Request("https://hub/v1/audit/retention/preview?since=100&before=200"),
    store, { tenantId: "tenant-1", scopes: ["audit:read"] }, 300,
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    previewOnly: true,
    window: { since: 100, before: 200 },
    eligibleCount: 0,
    oldestEventAt: null,
    newestEventAt: null,
  });
  assert.equal(store.calls.length, 1);
});
