import test from "node:test";
import assert from "node:assert/strict";
import { decideAgentCardRefresh } from "./agent-discovery-refresh-policy.js";

const base = { now: 2000, fetchedAt: 1900, ttlSeconds: 300, etag: '"v1"' };

test("uses a fresh cached Agent Card without network revalidation", () => {
  assert.deepEqual(decideAgentCardRefresh(base), {
    action: "use_cached", reason: "fresh", ageSeconds: 100, ifNoneMatch: null
  });
});

test("requests conditional refresh when an ETag exists and the card expires", () => {
  const result = decideAgentCardRefresh({ ...base, now: 2300 });
  assert.equal(result.action, "refresh");
  assert.equal(result.ifNoneMatch, '"v1"');
});

test("uses bounded stale-if-error only inside the configured stale window", () => {
  const result = decideAgentCardRefresh({ ...base, now: 2400, lastFailureAt: 2400 });
  assert.equal(result.action, "use_stale");
  const expired = decideAgentCardRefresh({ ...base, now: 90000, lastFailureAt: 90000 });
  assert.equal(expired.action, "defer");
});

test("force bypasses cache and refresh backoff", () => {
  const result = decideAgentCardRefresh({ ...base, force: true, lastFailureAt: 1999 });
  assert.equal(result.action, "refresh");
  assert.equal(result.reason, "forced");
});

test("rejects malformed clocks, TTLs and header injection in ETags", () => {
  assert.throws(() => decideAgentCardRefresh({ ...base, fetchedAt: 2001 }), /future/);
  assert.throws(() => decideAgentCardRefresh({ ...base, ttlSeconds: 0 }), /ttlSeconds/);
  assert.throws(() => decideAgentCardRefresh({ ...base, etag: 'x\r\nInjected: yes' }), /etag/);
});
