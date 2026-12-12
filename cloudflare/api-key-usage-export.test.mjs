import test from "node:test";
import assert from "node:assert/strict";
import { exportApiKeyUsageEventsCsv, handleApiKeyUsageExportRequest } from "./api-key-usage-export.js";

function fakeDb({ key = { id: "key-1" }, events = [] } = {}) {
  const calls = [];
  return { calls, prepare(sql) { return { bind(...args) { return {
    async first() { calls.push({ sql, args }); return key; },
    async all() { calls.push({ sql, args }); return { results: events }; },
  }; } }; } };
}

test("API-key usage CSV is tenant-bound, retains revoked-key history and excludes credentials", async () => {
  const db = fakeDb({ events: [{ id: "e1", event_type: "task.completed", units: 2, agent_id: "agent-1", api_key_id: "key-1", occurred_at: 150 }] });
  const response = await exportApiKeyUsageEventsCsv(db, "tenant-1", "key-1", { since: 100, until: 200, limit: 10, now: 100 });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-disposition"), /api-key-usage-events\.csv/);
  const body = await response.text();
  assert.ok(body.includes('"e1","task.completed","2","agent-1","key-1"'));
  assert.ok(body.includes("\r\n"));
  assert.doesNotMatch(body, /key_hash|secret|credential/i);
  assert.match(db.calls[0].sql, /FROM api_keys WHERE tenant_id=\? AND id=\?/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", "key-1"]);
  assert.match(db.calls[1].sql, /WHERE tenant_id=\? AND api_key_id=\? AND occurred_at>=\? AND occurred_at<\?/);
  assert.deepEqual(db.calls[1].args, ["tenant-1", "key-1", 100, 200, 10]);
});

test("API-key usage CSV returns null for missing or foreign keys and rejects oversized exports", async () => {
  const missing = fakeDb({ key: null });
  assert.equal(await exportApiKeyUsageEventsCsv(missing, "tenant-1", "key-foreign", { since: 100, until: 200 }), null);
  assert.equal(missing.calls.length, 1);
  await assert.rejects(() => exportApiKeyUsageEventsCsv(fakeDb(), "tenant-1", "key-1", { since: 100, until: 200, limit: 5001 }), /1-5000/);
});

test("API-key usage CSV HTTP requires both scopes and rejects invalid parameters before D1", async () => {
  const url = "https://hub/v1/api-keys/key-1/usage/export.csv";
  const deniedDb = fakeDb();
  const denied = await handleApiKeyUsageExportRequest(new Request(url), deniedDb, { tenantId: "tenant-1", scopes: ["keys:read"] }, "key-1");
  assert.equal(denied.status, 403);
  assert.equal(deniedDb.calls.length, 0);
  for (const query of ["?since=", "?limit=5001", "?unknown=1", "?since=1&since=2"]) {
    const db = fakeDb();
    const response = await handleApiKeyUsageExportRequest(new Request(url + query), db, { tenantId: "tenant-1", scopes: ["keys:read", "usage:read"] }, "key-1");
    assert.equal(response.status, 400, query);
    assert.equal(db.calls.length, 0, query);
  }
});
