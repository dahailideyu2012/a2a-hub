const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const STATES = new Set(["pending", "active", "suspended", "revoked"]);
function plain(value) { return !!value && typeof value === "object" && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null); }
function integer(value, name, min = 0, max = Number.MAX_SAFE_INTEGER) { if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(name + " is invalid"); }
function denied(reason) { return Object.freeze({ accepted: false, idempotent: false, reason }); }
function validIdentity(value) { return typeof value === "string" && ID.test(value); }

export function evaluateAgentRegistrationTransition({ current = null, operation, tenantId, agentId, revision, heartbeatAt, expiresAt, now, maxRegistrationTtlSeconds = 3600, clockSkewSeconds = 0 } = {}) {
  if (!validIdentity(tenantId)) throw new TypeError("tenantId is invalid");
  if (!validIdentity(agentId)) throw new TypeError("agentId is invalid");
  if (!["register", "activate", "heartbeat", "suspend", "revoke"].includes(operation)) throw new TypeError("operation is invalid");
  integer(revision, "revision", 1); integer(heartbeatAt, "heartbeatAt"); integer(expiresAt, "expiresAt"); integer(now, "now");
  integer(maxRegistrationTtlSeconds, "maxRegistrationTtlSeconds", 1, 86400);
  integer(clockSkewSeconds, "clockSkewSeconds", 0, 300);
  if (heartbeatAt > now + clockSkewSeconds) return denied("heartbeat_in_future");
  if (expiresAt <= now) return denied("registration_expired");
  if (expiresAt - now > maxRegistrationTtlSeconds) return denied("registration_ttl_exceeds_policy");

  if (operation === "register") {
    if (current !== null) return denied("already_registered");
    if (revision !== 1) return denied("initial_revision_must_be_one");
    const state = Object.freeze({ tenantId, agentId, revision, status: "pending", heartbeatAt, expiresAt });
    return Object.freeze({ accepted: true, idempotent: false, reason: "registered_pending", state });
  }
  if (!plain(current) || !validIdentity(current.tenantId) || !validIdentity(current.agentId) || !STATES.has(current.status)) return denied("current_registration_invalid");
  if (current.tenantId !== tenantId || current.agentId !== agentId) return denied("registration_identity_mismatch");
  integer(current.revision, "current.revision", 1); integer(current.heartbeatAt, "current.heartbeatAt"); integer(current.expiresAt, "current.expiresAt");
  if (revision === current.revision && heartbeatAt === current.heartbeatAt && expiresAt === current.expiresAt) {
    const sameOperation = (operation === "activate" && current.status === "active") ||
      (operation === "heartbeat" && current.status === "active") ||
      (operation === "suspend" && current.status === "suspended") ||
      (operation === "revoke" && current.status === "revoked");
    if (sameOperation) return Object.freeze({ accepted: true, idempotent: true, reason: "exact_replay", state: Object.freeze({ ...current }) });
  }
  if (revision !== current.revision + 1) return denied("revision_not_monotonic");
  if (current.expiresAt <= now && operation !== "revoke") return denied("current_registration_expired");
  if (heartbeatAt < current.heartbeatAt) return denied("heartbeat_regressed");

  let status;
  if (operation === "activate" && current.status === "pending") status = "active";
  else if (operation === "heartbeat" && current.status === "active") status = "active";
  else if (operation === "suspend" && (current.status === "pending" || current.status === "active")) status = "suspended";
  else if (operation === "revoke" && current.status !== "revoked") status = "revoked";
  else return denied("transition_not_allowed");

  const state = Object.freeze({ tenantId, agentId, revision, status, heartbeatAt, expiresAt });
  return Object.freeze({ accepted: true, idempotent: false, reason: operation + "_accepted", state });
}
