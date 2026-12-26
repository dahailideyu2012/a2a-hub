const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const integer = value => Number.isSafeInteger(value) && value >= 0;
export function evaluateCapabilitySnapshotFreshness({tenantId,agentId,revision,observedAt,expiresAt,now,maxAgeMs} = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId) || typeof agentId !== "string" || !ID.test(agentId) ||
      !integer(revision) || revision < 1 || ![observedAt,expiresAt,now,maxAgeMs].every(integer) || maxAgeMs === 0 || expiresAt <= observedAt)
    return Object.freeze({usable:false,reason:"input_invalid"});
  if (observedAt > now) return Object.freeze({usable:false,reason:"snapshot_from_future"});
  if (now >= expiresAt) return Object.freeze({usable:false,reason:"snapshot_expired"});
  const ageMs = now - observedAt;
  if (ageMs > maxAgeMs) return Object.freeze({usable:false,reason:"snapshot_stale",ageMs});
  return Object.freeze({usable:true,reason:"snapshot_fresh",ageMs,revision});
}