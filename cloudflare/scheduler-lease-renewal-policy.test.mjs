import test from "node:test";
import assert from "node:assert/strict";
import { decideSchedulerLeaseRenewal } from "./scheduler-lease-renewal-policy.js";
const base = {
  now: 100, leaseStartedAt: 0, leaseExpiresAt: 110, generation: 3,
  expectedGeneration: 3, requestedTtlSeconds: 60, maxTtlSeconds: 60,
  renewBeforeSeconds: 20, maxLeaseDurationSeconds: 300
};
test("waits until the configured renewal window", () => {
  assert.equal(decideSchedulerLeaseRenewal({ ...base, leaseExpiresAt: 150 }).action, "wait");
});
test("renews with a bounded TTL and increments the fencing generation", () => {
  assert.deepEqual(decideSchedulerLeaseRenewal(base), {
    action: "renew", reason: null, expiresAt: 160, nextGeneration: 4, ttlSeconds: 60
  });
});
test("rejects stale generations and expired leases", () => {
  assert.equal(decideSchedulerLeaseRenewal({ ...base, expectedGeneration: 2 }).reason, "stale_generation");
  assert.equal(decideSchedulerLeaseRenewal({ ...base, now: 111 }).reason, "lease_expired");
});
test("never renews beyond the maximum total lease duration", () => {
  const result = decideSchedulerLeaseRenewal({ ...base, leaseStartedAt: 0, now: 290, leaseExpiresAt: 295, maxLeaseDurationSeconds: 300 });
  assert.equal(result.expiresAt, 300);
  assert.equal(result.ttlSeconds, 10);
  assert.equal(decideSchedulerLeaseRenewal({ ...base, now: 311, leaseStartedAt: 0, leaseExpiresAt: 310, maxLeaseDurationSeconds: 300 }).reason, "lease_expired");
});
test("rejects invalid clocks, TTLs and generation bounds", () => {
  assert.throws(() => decideSchedulerLeaseRenewal({ ...base, now: -1 }), /now/);
  assert.throws(() => decideSchedulerLeaseRenewal({ ...base, requestedTtlSeconds: 0 }), /requestedTtlSeconds/);
  assert.throws(() => decideSchedulerLeaseRenewal({ ...base, leaseStartedAt: 120 }), /timestamps/);
});
