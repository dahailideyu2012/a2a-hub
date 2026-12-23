const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_INPUT_BYTES = 32 * 1024;

function requiredId(value, name) {
  if (typeof value !== "string" || !ID.test(value)) throw new TypeError(`${name} is invalid`);
  return value;
}

function plainObject(value, name) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new TypeError(`${name} must be a plain object`);
  }
}

function byteLength(value) {
  return new TextEncoder().encode(value).byteLength;
}

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/**
 * Produce a fenced checkpoint when a remote A2A task requests more input.
 * This is a pure domain primitive; persistence and remote tasks/send remain caller-owned.
 */
export function checkpointRemoteInputRequired({
  tenantId, taskId, remoteTaskId, leaseToken, expectedLeaseToken,
  remoteState, input, now, previousCheckpoint = null,
}) {
  requiredId(tenantId, "tenantId");
  requiredId(taskId, "taskId");
  requiredId(remoteTaskId, "remoteTaskId");
  if (typeof leaseToken !== "string" || !leaseToken || leaseToken.length > 256 ||
      leaseToken !== expectedLeaseToken) {
    const error = new Error("execution lease fence does not match");
    error.code = "lease_fence_mismatch";
    throw error;
  }
  if (remoteState !== "input-required") {
    const error = new Error("remote task is not waiting for input");
    error.code = "remote_state_not_input_required";
    throw error;
  }
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("now must be a non-negative safe integer");
  plainObject(input, "input");
  const serialized = JSON.stringify(input);
  if (serialized === undefined || byteLength(serialized) > MAX_INPUT_BYTES) {
    const error = new RangeError("continuation input exceeds 32 KiB");
    error.code = "continuation_input_too_large";
    throw error;
  }
  if (previousCheckpoint !== null) {
    plainObject(previousCheckpoint, "previousCheckpoint");
    if (previousCheckpoint.tenantId !== tenantId || previousCheckpoint.taskId !== taskId ||
        previousCheckpoint.remoteTaskId !== remoteTaskId) {
      const error = new Error("continuation checkpoint identity mismatch");
      error.code = "continuation_identity_mismatch";
      throw error;
    }
    if (previousCheckpoint.leaseToken !== leaseToken) {
      const error = new Error("continuation checkpoint belongs to an older execution lease");
      error.code = "lease_fence_mismatch";
      throw error;
    }
    if (!Number.isSafeInteger(previousCheckpoint.revision) || previousCheckpoint.revision < 1) {
      throw new TypeError("previous checkpoint revision is invalid");
    }
  }
  return deepFreeze({
    tenantId, taskId, remoteTaskId, leaseToken,
    remoteState: "input-required",
    input: JSON.parse(serialized),
    revision: previousCheckpoint ? previousCheckpoint.revision + 1 : 1,
    updatedAt: now,
  });
}

export function assertContinuationFence(checkpoint, { tenantId, taskId, remoteTaskId, leaseToken }) {
  plainObject(checkpoint, "checkpoint");
  const matches = checkpoint.tenantId === tenantId && checkpoint.taskId === taskId &&
    checkpoint.remoteTaskId === remoteTaskId && checkpoint.leaseToken === leaseToken &&
    checkpoint.remoteState === "input-required";
  if (!matches) {
    const error = new Error("continuation checkpoint fence mismatch");
    error.code = "continuation_fence_mismatch";
    throw error;
  }
  return true;
}

export const REMOTE_CONTINUATION_MAX_INPUT_BYTES = MAX_INPUT_BYTES;
