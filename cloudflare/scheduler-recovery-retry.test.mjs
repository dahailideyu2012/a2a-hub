import test from "node:test";
import assert from "node:assert/strict";
import { computeSchedulerRetryDelay, classifyExpiredSchedulerLease, canDispatchScheduledTask } from "./scheduler-recovery-retry.js";
test("computes capped exponential retry delays", () => {
  assert.deepEqual([1, 2, 3, 4, 8].map(n => computeSchedulerRetryDelay(n)), [5, 10, 20, 40, 640]);
  assert.equal(computeSchedulerRetryDelay(20), 900);
});
test("recovers only expired leases and respects attempt budget", () => {
  assert.deepEqual(classifyExpiredSchedulerLease({ status: "leased", leaseExpiresAt: 100, now: 101, attemptCount: 1, maxAttempts: 3 }), { action: "retry", reason: "lease_expired", delaySeconds: 5, retryAt: 106 });
  assert.equal(classifyExpiredSchedulerLease({ status: "leased", leaseExpiresAt: 120, now: 100, attemptCount: 1, maxAttempts: 3 }).action, "wait");
  assert.equal(classifyExpiredSchedulerLease({ status: "leased", leaseExpiresAt: 90, now: 100, attemptCount: 3, maxAttempts: 3 }).action, "fail");
  assert.equal(classifyExpiredSchedulerLease({ status: "completed", leaseExpiresAt: 90, now: 100, attemptCount: 1, maxAttempts: 3 }).reason, "not_leased");
});
test("dispatch requires readiness, availability and completed dependencies", () => {
  assert.equal(canDispatchScheduledTask({ status: "ready", availableAt: 10, now: 10, dependencies: [{ status: "completed" }] }).allowed, true);
  assert.equal(canDispatchScheduledTask({ status: "ready", availableAt: 11, now: 10 }).reason, "not_available");
  assert.equal(canDispatchScheduledTask({ status: "ready", availableAt: 10, now: 10, dependencies: [{ status: "failed" }] }).reason, "dependency_incomplete");
});
test("rejects unsafe arithmetic and invalid policy bounds", () => {
  assert.throws(() => computeSchedulerRetryDelay(0), /attemptCount/);
  assert.throws(() => classifyExpiredSchedulerLease({ status: "leased", leaseExpiresAt: 1, now: Number.MAX_SAFE_INTEGER, attemptCount: 1, maxAttempts: 2 }), /retryAt/);
});
