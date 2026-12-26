const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const safe = value => Number.isSafeInteger(value) && value >= 0;
const STATES = new Set(["unregistered", "active", "suspended", "revoked"]);

/** Evaluates an Agent registration transition; the caller must persist it atomically. */
export function evaluateAgentRegistrationTransition({
  tenantId, agentId, currentStatus = "unregistered", action,
  generation = 0, expectedGeneration = 0, now,
  registeredAt = null, lastHeartbeatAt = null
} = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId) ||
      typeof agentId !== "string" || !ID.test(agentId) ||
      !STATES.has(currentStatus) ||
      !["register", "heartbeat", "suspend", "resume", "revoke"].includes(action) ||
      ![generation, expectedGeneration, now].every(safe) ||
      generation !== expectedGeneration ||
      (registeredAt !== null && (!safe(registeredAt) || registeredAt > now)) ||
      (lastHeartbeatAt !== null && !safe(lastHeartbeatAt)) ||
      (currentStatus !== "unregistered" && registeredAt === null))
    return Object.freeze({ allowed: false, reason: "input_invalid" });
  if (action !== "heartbeat" && lastHeartbeatAt !== null && lastHeartbeatAt > now)
    return Object.freeze({ allowed: false, reason: "input_invalid" });
  if (generation === Number.MAX_SAFE_INTEGER && action !== "heartbeat")
    return Object.freeze({ allowed: false, reason: "generation_exhausted" });

  const next = (status, reason) => Object.freeze({
    allowed: true, reason, nextStatus: status,
    nextGeneration: action === "heartbeat" ? generation : generation + 1,
    registeredAt: action === "register" ? now : registeredAt,
    lastHeartbeatAt: action === "register" || action === "heartbeat" || action === "resume"
      ? now : lastHeartbeatAt
  });
  if (action === "register") {
    if (!["unregistered", "revoked"].includes(currentStatus))
      return Object.freeze({ allowed: false, reason: "registration_not_allowed" });
    return next("active", "registered");
  }
  if (action === "heartbeat") {
    if (currentStatus !== "active")
      return Object.freeze({ allowed: false, reason: "agent_not_active" });
    if (lastHeartbeatAt !== null && now < lastHeartbeatAt)
      return Object.freeze({ allowed: false, reason: "heartbeat_out_of_order" });
    return next("active", "heartbeat_recorded");
  }
  if (action === "suspend" && currentStatus === "active") return next("suspended", "suspended");
  if (action === "resume" && currentStatus === "suspended") return next("active", "resumed");
  if (action === "revoke" && ["active", "suspended"].includes(currentStatus)) return next("revoked", "revoked");
  return Object.freeze({ allowed: false, reason: "transition_not_allowed" });
}
