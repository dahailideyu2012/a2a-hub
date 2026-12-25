const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SKILL = /^[a-z0-9][a-z0-9._:-]{0,63}$/;
function plain(value) { return !!value && typeof value === "object" && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null); }
function integer(value, name) { if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(name + " is invalid"); }
function normalizeSkills(value) {
  if (!Array.isArray(value) || value.length > 64) throw new TypeError("skills are invalid");
  const out = value.map(item => {
    if (typeof item !== "string") throw new TypeError("skill is invalid");
    const normalized = item.trim().toLowerCase();
    if (!SKILL.test(normalized)) throw new TypeError("skill is invalid");
    return normalized;
  });
  return [...new Set(out)].sort();
}
export function routeAgentCandidates({ tenantId, requiredSkills, candidates, now, maxResults = 10, maxAgeSeconds = 300 } = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId)) throw new TypeError("tenantId is invalid");
  if (!Array.isArray(candidates) || candidates.length > 10000) throw new TypeError("candidates are invalid");
  integer(now, "now");
  if (!Number.isSafeInteger(maxResults) || maxResults < 1 || maxResults > 100) throw new RangeError("maxResults is invalid");
  if (!Number.isSafeInteger(maxAgeSeconds) || maxAgeSeconds < 1 || maxAgeSeconds > 86400) throw new RangeError("maxAgeSeconds is invalid");
  const required = normalizeSkills(requiredSkills);
  if (!required.length) throw new TypeError("requiredSkills must not be empty");
  const ranked = [];
  for (const candidate of candidates) {
    if (!plain(candidate) || candidate.tenantId !== tenantId || candidate.enabled !== true) continue;
    if (typeof candidate.agentId !== "string" || !ID.test(candidate.agentId)) continue;
    if (!Number.isSafeInteger(candidate.lastSeenAt) || candidate.lastSeenAt < 0 || candidate.lastSeenAt > now || now - candidate.lastSeenAt > maxAgeSeconds) continue;
    let skills;
    try { skills = normalizeSkills(candidate.skills); } catch { continue; }
    const matched = required.filter(skill => skills.includes(skill));
    if (matched.length !== required.length) continue;
    ranked.push({ agentId: candidate.agentId, score: matched.length, matchedSkills: matched, lastSeenAt: candidate.lastSeenAt });
  }
  ranked.sort((a, b) => b.score - a.score || b.lastSeenAt - a.lastSeenAt || a.agentId.localeCompare(b.agentId, "en"));
  return ranked.slice(0, maxResults).map(item => Object.freeze({ ...item, matchedSkills: Object.freeze([...item.matchedSkills]) }));
}
