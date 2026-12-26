const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const METHOD = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/;
const validPath = value => typeof value === "string" && value.startsWith("/") &&
  !/[?#\\]/.test(value) && !value.includes("//") &&
  !value.split("/").some(part => part === "." || part === "..");
function validScopes(scopes) {
  return Array.isArray(scopes) && scopes.length <= 64 &&
    scopes.every(scope => typeof scope === "string" && ID.test(scope) && scope !== "*") &&
    new Set(scopes).size === scopes.length;
}
/** Binds signed webhook claims to the received request; performs no cryptography. */
export function evaluateWebhookRequestBinding({
  tenantId, signedTenantId, audience, expectedAudience,
  method, signedMethod, path, signedPath, requiredScope, grantedScopes
} = {}) {
  if (![tenantId, signedTenantId, audience, expectedAudience, requiredScope].every(value =>
      typeof value === "string" && ID.test(value)) ||
      !METHOD.test(method || "") || !METHOD.test(signedMethod || "") ||
      !validPath(path) || !validPath(signedPath) || !validScopes(grantedScopes))
    return Object.freeze({ bound: false, reason: "input_invalid" });
  if (tenantId !== signedTenantId) return Object.freeze({ bound: false, reason: "tenant_mismatch" });
  if (audience !== expectedAudience) return Object.freeze({ bound: false, reason: "audience_mismatch" });
  if (method !== signedMethod) return Object.freeze({ bound: false, reason: "method_mismatch" });
  if (path !== signedPath) return Object.freeze({ bound: false, reason: "path_mismatch" });
  if (!grantedScopes.includes(requiredScope)) return Object.freeze({ bound: false, reason: "scope_missing" });
  return Object.freeze({ bound: true, reason: "request_bound" });
}
