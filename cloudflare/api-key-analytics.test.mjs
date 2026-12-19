import test from "node:test";
import assert from "node:assert/strict";
import { getApiKeyExpiryHorizon, getApiKeyAgeSummary, getApiKeyScopeDistribution, getApiKeyLastUsedHorizon, getApiKeyCreatedDaily, getApiKeyRevocationDaily, getApiKeyLastUsedDaily, getApiKeyExpiryDaily, getApiKeyPrivilegeTierSummary } from "./api-key-analytics.js";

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

test("API key last-used horizon separates never-used and stale active keys",async()=>{const now=1_800_000_000;const db=dbMock([{usage_horizon:"never_used",key_count:2}]);const r=await getApiKeyLastUsedHorizon(db,"tenant-1",now);assert.equal(r.groups[0].usageHorizon,"never_used");assert.deepEqual(db.calls[0].args,[now-7*86400,now-30*86400,now-90*86400,"tenant-1"]);assert.match(db.calls[0].sql,/last_used_at IS NULL/);assert.match(db.calls[0].sql,/status='active'/);});
test("API key creation daily validates range before tenant query",async()=>{const db=dbMock([{day:"2026-12-19",status:"active",key_count:2}]);const r=await getApiKeyCreatedDaily(db,"tenant-1",{since:100,until:200});assert.equal(r.days[0].keyCount,2);assert.deepEqual(db.calls[0].args,["tenant-1",100,200]);assert.match(db.calls[0].sql,/FROM api_keys WHERE tenant_id=\?/);const bad=dbMock();await assert.rejects(()=>getApiKeyCreatedDaily(bad,"tenant-1",{since:0,until:366*86400+1}),/range/);assert.equal(bad.calls.length,0);});
test("API key revocation daily counts only successful tenant audit events",async()=>{const db=dbMock([{day:"2026-12-19",revocation_count:3}]);const r=await getApiKeyRevocationDaily(db,"tenant-1",{since:100,until:200});assert.equal(r.days[0].revocationCount,3);assert.deepEqual(db.calls[0].args,["tenant-1",100,200]);assert.match(db.calls[0].sql,/action='api_key.revoked'/);assert.match(db.calls[0].sql,/outcome='success'/);});


test("API key last-used daily groups historical use by UTC day and status", async () => {
  const db = dbMock([{ day: "2026-12-19", status: "active", key_count: 2 }]);
  const result = await getApiKeyLastUsedDaily(db, "tenant-1", { since: 100, until: 200 });
  assert.deepEqual(result.days, [{ day: "2026-12-19", status: "active", keyCount: 2 }]);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 200]);
  assert.match(db.calls[0].sql, /last_used_at>=\? AND last_used_at</);
  assert.match(db.calls[0].sql, /GROUP BY day,status/);
  const bad = dbMock();
  await assert.rejects(() => getApiKeyLastUsedDaily(bad, "tenant-1", { since: 0, until: 367 * 86400 }), /366 days/);
  assert.equal(bad.calls.length, 0);
});

test("API key expiry daily counts only active keys with finite expiry", async () => {
  const db = dbMock([{ day: "2026-12-20", key_count: 4 }]);
  const result = await getApiKeyExpiryDaily(db, "tenant-1", { since: 100, until: 200 });
  assert.deepEqual(result.days, [{ day: "2026-12-20", keyCount: 4 }]);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 200]);
  assert.match(db.calls[0].sql, /status='active' AND expires_at IS NOT NULL/);
  assert.match(db.calls[0].sql, /expires_at>=\? AND expires_at</);
});

test("API key privilege tier summary classifies active tenant keys without returning key material", async () => {
  const db = dbMock([{ privilege_tier: "admin", key_count: 1 }, { privilege_tier: "write", key_count: 2 }]);
  const result = await getApiKeyPrivilegeTierSummary(db, "tenant-1");
  assert.deepEqual(result.groups, [{ privilegeTier: "admin", keyCount: 1 }, { privilegeTier: "write", keyCount: 2 }]);
  assert.deepEqual(db.calls[0].args, ["tenant-1"]);
  assert.match(db.calls[0].sql, /k\.tenant_id=\? AND k\.status='active'/);
  assert.match(db.calls[0].sql, /'keys:admin'/);
  assert.match(db.calls[0].sql, /'sessions:write'/);
  assert.doesNotMatch(db.calls[0].sql, /key_hash|key_prefix|scopes_json\s*,/i);
  const bad = dbMock();
  await assert.rejects(() => getApiKeyPrivilegeTierSummary(bad, "bad tenant"), /tenantId/);
  assert.equal(bad.calls.length, 0);
});
