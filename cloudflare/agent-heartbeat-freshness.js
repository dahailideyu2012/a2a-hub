const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const safeTime = value => Number.isSafeInteger(value) && value >= 0;

/** Evaluates heartbeat freshness only; it does not authenticate or update a registry. */
export function evaluateAgentHeartbeatFreshness({tenantId,agentId,heartbeatAt,now,ttlMs,maxFutureSkewMs=0}={}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId) || typeof agentId !== "string" || !ID.test(agentId) ||
      ![heartbeatAt,now,ttlMs,maxFutureSkewMs].every(safeTime) || ttlMs === 0)
    return Object.freeze({fresh:false,reason:"input_invalid"});
  if (heartbeatAt > now && heartbeatAt - now > maxFutureSkewMs)
    return Object.freeze({fresh:false,reason:"heartbeat_from_future"});
  if (now >= heartbeatAt && now - heartbeatAt > ttlMs)
    return Object.freeze({fresh:false,reason:"heartbeat_expired"});
  return Object.freeze({fresh:true,reason:"fresh",ageMs:Math.max(0,now-heartbeatAt)});
}