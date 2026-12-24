import test from "node:test";
import assert from "node:assert/strict";
import { transitionCircuitBreaker } from "./scheduler-circuit-breaker.js";

const config = { failureThreshold: 2, cooldownSeconds: 30 };
const closed = { mode: "closed", failures: 0, openedAt: null, activeProbe: null, epoch: 0 };

test("opens after the configured consecutive failure threshold", () => {
  const first = transitionCircuitBreaker(closed, { now: 10, type: "failure" }, config);
  assert.equal(first.state.mode, "closed");
  const second = transitionCircuitBreaker(first.state, { now: 11, type: "failure" }, config);
  assert.equal(second.action, "open");
  assert.equal(second.state.openedAt, 11);
});

test("rejects while open and before cooldown expiry", () => {
  const result = transitionCircuitBreaker(
    { mode: "open", failures: 2, openedAt: 100, activeProbe: null, epoch: 1 },
    { now: 129, type: "tick", probeId: "probe-1" }, config
  );
  assert.equal(result.action, "reject");
});

test("grants one half-open probe after cooldown", () => {
  const result = transitionCircuitBreaker(
    { mode: "open", failures: 2, openedAt: 100, activeProbe: null, epoch: 1 },
    { now: 130, type: "tick", probeId: "probe-1" }, config
  );
  assert.equal(result.action, "allow_probe");
  assert.equal(result.state.mode, "half_open");
  assert.equal(result.state.activeProbe, "probe-1");
});

test("ignores stale probes, closes on success and reopens on failure", () => {
  const half = { mode: "half_open", failures: 2, openedAt: 100, activeProbe: "p1", epoch: 2 };
  assert.equal(transitionCircuitBreaker(half, { now: 140, type: "success", probeId: "old" }, config).reason, "stale_probe");
  assert.equal(transitionCircuitBreaker(half, { now: 140, type: "success", probeId: "p1" }, config).state.mode, "closed");
  assert.equal(transitionCircuitBreaker(half, { now: 140, type: "failure", probeId: "p1" }, config).state.mode, "open");
});

test("validates event and breaker bounds", () => {
  assert.throws(() => transitionCircuitBreaker(closed, { now: -1, type: "failure" }, config), /now/);
  assert.throws(() => transitionCircuitBreaker(closed, { now: 1, type: "other" }, config), /event type/);
  assert.throws(() => transitionCircuitBreaker(closed, { now: 1, type: "failure" }, { failureThreshold: 0 }), /failureThreshold/);
});
