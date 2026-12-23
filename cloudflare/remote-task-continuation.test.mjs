import test from "node:test";
import assert from "node:assert/strict";
import { checkpointRemoteInputRequired, assertContinuationFence, REMOTE_CONTINUATION_MAX_INPUT_BYTES } from "./remote-task-continuation.js";

const base = { tenantId: "tenant-1", taskId: "task-1", remoteTaskId: "remote-1", leaseToken: "lease-1", expectedLeaseToken: "lease-1", remoteState: "input-required", input: { answer: "continue" }, now: 100 };

test("creates an immutable tenant/task/remote-task/lease-fenced checkpoint", () => {
  const checkpoint = checkpointRemoteInputRequired(base);
  assert.equal(checkpoint.revision, 1);
  assert.equal(checkpoint.remoteTaskId, "remote-1");
  assert.deepEqual(checkpoint.input, { answer: "continue" });
  assert.equal(Object.isFrozen(checkpoint), true);
  assert.equal(Object.isFrozen(checkpoint.input), true);
  assert.equal(assertContinuationFence(checkpoint, base), true);
});

test("increments revision only for the same checkpoint identity and lease", () => {
  const first = checkpointRemoteInputRequired(base);
  const next = checkpointRemoteInputRequired({ ...base, input: { answer: "more" }, now: 101, previousCheckpoint: first });
  assert.equal(next.revision, 2);
  assert.deepEqual(next.input, { answer: "more" });
});

test("rejects stale lease tokens, cross-tenant identity and remote task substitution", () => {
  assert.throws(() => checkpointRemoteInputRequired({ ...base, expectedLeaseToken: "old" }), e => e.code === "lease_fence_mismatch");
  const prior = checkpointRemoteInputRequired(base);
  assert.throws(() => checkpointRemoteInputRequired({ ...base, tenantId: "tenant-2", previousCheckpoint: prior }), e => e.code === "continuation_identity_mismatch");
  assert.throws(() => checkpointRemoteInputRequired({ ...base, remoteTaskId: "remote-2", previousCheckpoint: prior }), e => e.code === "continuation_identity_mismatch");
  assert.throws(() => assertContinuationFence(prior, { ...base, leaseToken: "lease-old" }), e => e.code === "continuation_fence_mismatch");
});

test("accepts only input-required state, plain JSON objects and bounded UTF-8 input", () => {
  assert.throws(() => checkpointRemoteInputRequired({ ...base, remoteState: "working" }), e => e.code === "remote_state_not_input_required");
  assert.throws(() => checkpointRemoteInputRequired({ ...base, input: [] }), /plain object/);
  assert.throws(() => checkpointRemoteInputRequired({ ...base, input: { value: "x".repeat(REMOTE_CONTINUATION_MAX_INPUT_BYTES) } }), e => e.code === "continuation_input_too_large");
  assert.throws(() => checkpointRemoteInputRequired({ ...base, now: Number.NaN }), /safe integer/);
});
