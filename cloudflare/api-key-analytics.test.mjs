import test from "node:test";
import assert from "node:assert/strict";
import { getApiKeyExpiryHorizon, getApiKeyAgeSummary, getApiKeyScopeDistribution } from "./api-key-analytics.js";

function dbMock(rows = []) {
  const calls = [];
  return { calls, prepare(sql) { return { bind(...args) { return { sql, args, async all() { calls.push({ sql, args }); return { results: rows }; } }; } }; } };
}

test("API key expiry horizon uses exact UTC-second boundaries and active tenant keys only", async () => {
  const now = 1_800_000_000;
  const db = dbMock([{ horizon: "within_7_days", key_count: 2 }]);
  const result = await getApiKeyExpiryHorizon(db, "tenant-1", now);
  assert.deepEqual(result.groups, [{ horizon: "within_7_days", keyCount: 2 }]);
  assert.deepEqual(db.calls[0].args, [now, now + 7 * 86400, now + 30 * 86400, now + 90 * 86400, "tenant-1"]);
  assert.match(db.calls[0].sql, /WHERE tenant_id=\? AND status='active'/);
  assert.match(db.calls[0].sql, /expires_at IS NULL/);
  assert.equal((db.calls[0].sql.match(/expires_at<=\\?/g) || []).length, 4);
});

test("API key age summary groups active keys into deterministic age buckets", async () => {
  const now = 1_800_000_000;
  const db = dbMock([{ age_bucket: "31_90_days", key_count: 4 }]);
  const result = await getApiKeyAgeSummary(db, "tenant-1", now);
  assert.deepEqual(result.groups, [{ ageBucket: "31_90_days", keyCount: 4 }]);
  assert.deepEqual(db.calls[0].args, [now - 30 * 86400, now - 90 * 86400, now - 180 * 86400, "tenant-1"]);
  assert.match(db.calls[0].sql, /ORDER BY CASE age_bucket/);
});

test("API key scope distribution returns aggregate scope names only", async () => {
  const db = dbMock([{ scope: "agents:read", key_count: 3 }]);
  const result = await getApiKeyScopeDistribution(db, "tenant-1");
  assert.deepEqual(result.groups, [{ scope: "agents:read", keyCount: 3 }]);
  assert.deepEqual(db.calls[0].args, ["tenant-1"]);
  assert.match(db.calls[0].sql, /k\.tenant_id=\?/);
  assert.match(db.calls[0].sql, /COUNT\(DISTINCT k\.id\)/);
  assert.doesNotMatch(db.calls[0].sql, /key_hash|secret/i);
});

test("API key analytics reject invalid identity/time before querying", async () => {
  const db = dbMock();
  await assert.rejects(() => getApiKeyExpiryHorizon(db, "bad tenant", 100), /tenantId/);
  await assert.rejects(() => getApiKeyAgeSummary(db, "tenant-1", -1), /timestamp/);
  assert.equal(db.calls.length, 0);
});
