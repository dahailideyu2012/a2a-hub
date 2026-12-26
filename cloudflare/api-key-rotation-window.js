const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const validTime = value => Number.isSafeInteger(value) && value >= 0;

/** Evaluates overlap eligibility only; never handles or compares secret key material. */
export function evaluateApiKeyRotationWindow({ tenantId, keyId, replacementKeyId, currentKeyActive, replacementKeyActive, replacementNotBefore, overlapEndsAt, now, currentScopes = [], replacementScopes = [] } = {}) {
  if (![tenantId, keyId, replacementKeyId].every(value => typeof value === "string" && ID.test(value)) ||
      keyId === replacementKeyId || typeof currentKeyActive !== "boolean" || typeof replacementKeyActive !== "boolean" ||
      ![replacementNotBefore, overlapEndsAt, now].every(validTime) || overlapEndsAt < replacementNotBefore ||
      !Array.isArray(currentScopes) || !Array.isArray(replacementScopes) ||
      !currentScopes.every(value => typeof value === "string" && ID.test(value)) ||
      !replacementScopes.every(value => typeof value === "string" && ID.test(value)) ||
      new Set(currentScopes).size !== currentScopes.length || new Set(replacementScopes).size !== replacementScopes.length) {
    return Object.freeze({ allowed: false, reason: "input_invalid" });
  }
  if (!replacementScopes.every(scope => currentScopes.includes(scope))) return Object.freeze({ allowed: false, reason: "scope_escalation" });
  if (!currentKeyActive) return Object.freeze({ allowed: false, reason: "current_key_inactive" });
  if (!replacementKeyActive || now < replacementNotBefore) return Object.freeze({ allowed: false, reason: "replacement_not_active" });
  if (now > overlapEndsAt) return Object.freeze({ allowed: false, reason: "rotation_window_expired" });
  return Object.freeze({ allowed: true, reason: "rotation_overlap_allowed", tenantId, currentKeyId: keyId, replacementKeyId });
}
