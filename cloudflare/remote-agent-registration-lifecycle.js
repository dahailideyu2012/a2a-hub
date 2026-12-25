const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const STATES = new Set(["pending", "active", "disabled", "revoked"]);
const FIELDS = ["tenantId", "agentId", "generation", "status", "observedAt", "expiresAt", "reactivate"];
function plain(value) { if (!value || typeof value !== "object" || Array.isArray(value)) return false; const proto = Object.getPrototypeOf(value); return proto === Object.prototype || proto === null; }
function integer(value, minimum = 0) { return Number.isSafeInteger(value) && value >= minimum; }
function reject(reason) { return { accepted: false, idempotent: false, reason }; }
function snapshot(value) {
  if (!plain(value) || Object.keys(value).some(key => !FIELDS.includes(key))) return null;
  if (typeof value.tenantId !== "string" || !ID.test(value.tenantId) || typeof value.agentId !== "string" || !ID.test(value.agentId) ||
      !integer(value.generation, 1) || !STATES.has(value.status) || !integer(value.observedAt) || !integer(value.expiresAt, 1) ||
      value.expiresAt <= value.observedAt || (value.reactivate !== undefined && typeof value.reactivate !== "boolean")) return null;
  return { tenantId:value.tenantId, agentId:value.agentId, generation:value.generation, status:value.status, observedAt:value.observedAt, expiresAt:value.expiresAt, ...(value.reactivate === undefined ? {} : {reactivate:value.reactivate}) };
}
export function evaluateRemoteAgentRegistrationTransition({ current = null, incoming, now, maxTtlSeconds = 86400, maxClockSkewSeconds = 30 } = {}) {
  if (!integer(now) || !integer(maxTtlSeconds,1) || maxTtlSeconds > 604800 || !integer(maxClockSkewSeconds) || maxClockSkewSeconds > 300) return reject("policy_input_invalid");
  const next = snapshot(incoming);
  if (!next) return reject("registration_invalid");
  if (next.observedAt > now + maxClockSkewSeconds) return reject("registration_from_future");
  if (next.expiresAt <= now) return reject("registration_expired");
  if (next.expiresAt - next.observedAt > maxTtlSeconds) return reject("registration_ttl_exceeds_policy");
  if (current === null) {
    if (next.generation !== 1 || next.status !== "pending" || next.reactivate === true) return reject("initial_registration_invalid");
    return { accepted:true, idempotent:false, reason:"registration_created", registration:next };
  }
  const previous = snapshot(current);
  if (!previous || previous.tenantId !== next.tenantId || previous.agentId !== next.agentId) return reject("registration_identity_mismatch");
  if (next.generation < previous.generation) return reject("stale_generation");
  if (next.generation === previous.generation) return JSON.stringify(previous) === JSON.stringify(next)
    ? { accepted:true, idempotent:true, reason:"exact_registration_replay", registration:previous } : reject("generation_conflict");
  if (next.generation !== previous.generation + 1) return reject("generation_gap");
  if (previous.status === "revoked") return reject("registration_revoked_terminal");
  if (next.reactivate === true && !(previous.status === "disabled" && next.status === "active")) return reject("reactivation_not_permitted");
  const allowed = {
    pending:new Set(["pending","active","disabled","revoked"]),
    active:new Set(["active","disabled","revoked"]),
    disabled:new Set(["disabled","revoked",...(next.reactivate === true ? ["active"] : [])])
  };
  if (!allowed[previous.status]?.has(next.status)) return reject("status_transition_denied");
  return { accepted:true, idempotent:false, reason:"registration_advanced", registration:next };
}
