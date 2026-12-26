const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const validList = value => Array.isArray(value) && value.every(item => typeof item === "string" && ID.test(item)) && new Set(value).size === value.length;
const parseVersion = value => {
  if (typeof value !== "string" || !VERSION.test(value)) return null;
  const parts = value.split(".").map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
};
const compare = (a, b) => {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
};

/** Evaluates a remote Agent's advertised capabilities without performing discovery or trust verification. */
export function evaluateAgentCapabilityCompatibility({ tenantId, agentId, requiredCapabilities = [], optionalCapabilities = [], advertisedCapabilities = [], minimumVersions = {}, advertisedVersions = {} } = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId) || typeof agentId !== "string" || !ID.test(agentId) ||
      !validList(requiredCapabilities) || !validList(optionalCapabilities) || !validList(advertisedCapabilities) ||
      requiredCapabilities.some(x => optionalCapabilities.includes(x)) ||
      !minimumVersions || typeof minimumVersions !== "object" || Array.isArray(minimumVersions) ||
      !advertisedVersions || typeof advertisedVersions !== "object" || Array.isArray(advertisedVersions)) {
    return Object.freeze({ compatible: false, reason: "input_invalid" });
  }
  const required = [...requiredCapabilities].sort();
  const advertised = new Set(advertisedCapabilities);
  const missingRequired = required.filter(x => !advertised.has(x));
  const incompatibleVersions = [];
  for (const capability of required) {
    if (minimumVersions[capability] === undefined) continue;
    const minimum = parseVersion(minimumVersions[capability]);
    const actual = parseVersion(advertisedVersions[capability]);
    if (!minimum || !actual) return Object.freeze({ compatible: false, reason: "version_invalid", capability });
    if (compare(actual, minimum) < 0) incompatibleVersions.push(capability);
  }
  const missingOptional = [...optionalCapabilities].filter(x => !advertised.has(x)).sort();
  if (missingRequired.length || incompatibleVersions.length) {
    return Object.freeze({ compatible: false, reason: missingRequired.length ? "required_capability_missing" : "capability_version_too_old",
      missingRequired, incompatibleVersions: incompatibleVersions.sort(), missingOptional });
  }
  return Object.freeze({ compatible: true, reason: "compatible", missingRequired: [], incompatibleVersions: [], missingOptional });
}
