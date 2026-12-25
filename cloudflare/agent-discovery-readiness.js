const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
function plain(value) { return !!value && typeof value === "object" && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null); }
function integer(value, name, min = 0, max = Number.MAX_SAFE_INTEGER) { if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(name + " is invalid"); }
function blocked(reason) { return Object.freeze({ eligible: false, reason, availableSlots: 0 }); }

export function evaluateAgentReadiness({ tenantId, agent, now, heartbeatMaxAgeSeconds = 90, maxConcurrentTasks = 1 } = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId)) throw new TypeError("tenantId is invalid");
  integer(now, "now"); integer(heartbeatMaxAgeSeconds, "heartbeatMaxAgeSeconds", 1, 86400);
  integer(maxConcurrentTasks, "maxConcurrentTasks", 1, 10000);
  if (!plain(agent)) return blocked("agent_invalid");
  if (agent.tenantId !== tenantId) return blocked("tenant_mismatch");
  if (typeof agent.agentId !== "string" || !ID.test(agent.agentId)) return blocked("agent_id_invalid");
  if (agent.status !== "active") return blocked("agent_inactive");
  integer(agent.heartbeatAt, "heartbeatAt");
  if (agent.heartbeatAt > now || now - agent.heartbeatAt > heartbeatMaxAgeSeconds) return blocked("heartbeat_stale");
  const cooldownUntil = agent.cooldownUntil ?? 0;
  integer(cooldownUntil, "cooldownUntil");
  if (cooldownUntil > now) return blocked("cooldown_active");
  const activeTasks = agent.activeTasks ?? 0;
  integer(activeTasks, "activeTasks", 0, 1000000);
  const capacity = agent.maxConcurrentTasks ?? maxConcurrentTasks;
  integer(capacity, "agent.maxConcurrentTasks", 1, 10000);
  if (activeTasks >= capacity) return blocked("at_capacity");
  return Object.freeze({ eligible: true, reason: "ready", agentId: agent.agentId, availableSlots: capacity - activeTasks, heartbeatAt: agent.heartbeatAt });
}

export function rankReadyAgents({ tenantId, agents, now, heartbeatMaxAgeSeconds = 90, maxConcurrentTasks = 1, limit = 10 } = {}) {
  if (!Array.isArray(agents) || agents.length > 10000) throw new TypeError("agents are invalid");
  integer(limit, "limit", 1, 100);
  const ranked = [];
  for (const agent of agents) {
    try {
      const result = evaluateAgentReadiness({ tenantId, agent, now, heartbeatMaxAgeSeconds, maxConcurrentTasks });
      if (result.eligible) ranked.push(result);
    } catch { /* malformed peer snapshots fail closed and do not poison other candidates */ }
  }
  ranked.sort((a, b) => b.availableSlots - a.availableSlots || b.heartbeatAt - a.heartbeatAt || a.agentId.localeCompare(b.agentId, "en"));
  return ranked.slice(0, limit).map(item => Object.freeze({ ...item }));
}
