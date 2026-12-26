const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const validTime = value => Number.isSafeInteger(value) && value >= 0;

/** Pure revocation-freshness policy. Persistence and signature verification belong to the caller. */
export function evaluateCapabilityRevocation({ tenantId, agentId, capability, capabilityRevision, revocationRevision, revokedAt, observedAt, now } = {}) {
  if (![tenantId, agentId].every(value => typeof value === "string" && ID.test(value)) ||
      typeof capability !== "string" || !NAME.test(capability) ||
      ![capabilityRevision, revocationRevision].every(value => Number.isSafeInteger(value) && value >= 0) ||
      ![revokedAt, observedAt, now].every(validTime)) {
    return Object.freeze({ allowed: false, reason: "input_invalid" });
  }
  if (observedAt > now || revokedAt > now) return Object.freeze({ allowed: false, reason: "future_timestamp" });
  if (revocationRevision < capabilityRevision) return Object.freeze({ allowed: true, reason: "revocation_not_newer" });
  if (revocationRevision === capabilityRevision) return Object.freeze({ allowed: false, reason: "revision_conflict" });
  if (revokedAt > observedAt) return Object.freeze({ allowed: false, reason: "revocation_not_observed" });
  return Object.freeze({ allowed: false, reason: "capability_revoked", tenantId, agentId, capability, revocationRevision });
}
