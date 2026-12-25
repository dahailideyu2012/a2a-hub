import test from "node:test";
import assert from "node:assert/strict";
import { evaluateAgentRegistrationTransition as decide } from "./agent-registration-lifecycle.js";
const base = { tenantId: "tenant-a", agentId: "agent-a", revision: 1, heartbeatAt: 100, expiresAt: 500, now: 100 };
const pending = { tenantId: "tenant-a", agentId: "agent-a", revision: 1, status: "pending", heartbeatAt: 100, expiresAt: 500 };

test("registers pending and activates with a monotonic revision", () => {
  const registered = decide({ ...base, operation: "register", current: null });
  assert.equal(registered.state.status, "pending");
  const active = decide({ ...base, operation: "activate", current: pending, revision: 2, heartbeatAt: 110, now: 110 });
  assert.equal(active.state.status, "active");
  assert.equal(active.state.revision, 2);
});
test("binds every transition to the same tenant and Agent identity", () => {
  assert.equal(decide({ ...base, operation: "activate", current: pending, tenantId: "tenant-b", revision: 2 }).reason, "registration_identity_mismatch");
  assert.equal(decide({ ...base, operation: "activate", current: pending, agentId: "agent-b", revision: 2 }).reason, "registration_identity_mismatch");
});
test("rejects stale revisions, heartbeat regression and expired registrations", () => {
  assert.equal(decide({ ...base, operation: "activate", current: pending, revision: 1 }).reason, "revision_not_monotonic");
  assert.equal(decide({ ...base, operation: "heartbeat", current: { ...pending, status: "active" }, revision: 2, heartbeatAt: 99 }).reason, "heartbeat_regressed");
  assert.equal(decide({ ...base, operation: "heartbeat", current: { ...pending, status: "active", expiresAt: 99 }, revision: 2, now: 100 }).reason, "current_registration_expired");
});
test("supports exact idempotent replay and controlled suspend/revoke", () => {
  const active = { ...pending, status: "active", revision: 2, heartbeatAt: 110 };
  const replay = decide({ ...base, operation: "heartbeat", current: active, revision: 2, heartbeatAt: 110, expiresAt: 500, now: 110 });
  assert.equal(replay.idempotent, true);
  assert.equal(decide({ ...base, operation: "suspend", current: active, revision: 3, heartbeatAt: 120, now: 120 }).state.status, "suspended");
  assert.equal(decide({ ...base, operation: "revoke", current: active, revision: 3, heartbeatAt: 120, now: 120 }).state.status, "revoked");
});
test("bounds expiry, clock skew and operation inputs", () => {
  assert.equal(decide({ ...base, operation: "register", current: null, heartbeatAt: 102, now: 100 }).reason, "heartbeat_in_future");
  assert.equal(decide({ ...base, operation: "register", current: null, expiresAt: 3700 }).reason, "registration_ttl_exceeds_policy");
  assert.throws(() => decide({ ...base, operation: "unknown" }), /operation/);
});
