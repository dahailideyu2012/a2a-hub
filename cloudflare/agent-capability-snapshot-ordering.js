const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const safe = value => Number.isSafeInteger(value) && value >= 0;

/** Orders one remote capability snapshot against a caller-supplied stored version. */
export function evaluateCapabilitySnapshotOrdering({
  tenantId, agentId, snapshotVersion, storedVersion = 0,
  fetchedAt, now, expiresAt, maxAgeMs, payloadDigest, storedDigest = null
} = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId) ||
      typeof agentId !== "string" || !ID.test(agentId) ||
      ![snapshotVersion, storedVersion, fetchedAt, now, expiresAt, maxAgeMs].every(safe) ||
      snapshotVersion < 1 || maxAgeMs < 1 || fetchedAt > now || expiresAt < fetchedAt ||
      now - fetchedAt > maxAgeMs || now >= expiresAt ||
      typeof payloadDigest !== "string" || !DIGEST.test(payloadDigest) ||
      (storedDigest !== null && (typeof storedDigest !== "string" || !DIGEST.test(storedDigest))) ||
      ((storedVersion === 0) !== (storedDigest === null)))
    return Object.freeze({ accepted: false, reason: "input_invalid" });

  if (snapshotVersion < storedVersion)
    return Object.freeze({ accepted: false, reason: "snapshot_version_stale" });
  if (snapshotVersion === storedVersion) {
    if (payloadDigest === storedDigest)
      return Object.freeze({ accepted: true, duplicate: true, reason: "snapshot_unchanged" });
    return Object.freeze({ accepted: false, reason: "snapshot_version_conflict" });
  }
  return Object.freeze({ accepted: true, duplicate: false, reason: "snapshot_advanced",
    nextVersion: snapshotVersion, payloadDigest });
}
