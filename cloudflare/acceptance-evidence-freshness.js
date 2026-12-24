const SHA = /^[a-f0-9]{40}$/i;
const REQUIRED = ["python", "cloudflare_js", "safety_guard"];

function integer(value, name, min = 0) {
  if (!Number.isSafeInteger(value) || value < min) throw new RangeError(name + " is invalid");
}

export function classifyAcceptanceEvidenceFreshness(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("input is invalid");
  const { now, maxAgeSeconds = 86400, headSha, baseSha, checks, workbuddy } = input;
  integer(now, "now");
  integer(maxAgeSeconds, "maxAgeSeconds", 1);
  if (!SHA.test(headSha || "") || !SHA.test(baseSha || "")) throw new TypeError("commit identity is invalid");
  if (!Array.isArray(checks) || checks.length !== 3) throw new TypeError("exactly three CI checks are required");

  const reasons = [];
  const seen = new Set();
  for (const check of checks) {
    if (!check || !REQUIRED.includes(check.name) || seen.has(check.name) ||
        !SHA.test(check.headSha || "") || !SHA.test(check.baseSha || "")) {
      throw new TypeError("CI evidence identity is invalid");
    }
    seen.add(check.name);
    integer(check.observedAt, "check observedAt");
    if (check.observedAt > now) reasons.push("future_ci_evidence");
    else if (now - check.observedAt > maxAgeSeconds) reasons.push("stale_ci_evidence");
    if (check.headSha.toLowerCase() !== headSha.toLowerCase()) reasons.push("ci_head_mismatch");
    if (check.baseSha.toLowerCase() !== baseSha.toLowerCase()) reasons.push("ci_base_mismatch");
    if (check.status !== "success") reasons.push("ci_not_successful");
  }
  if (seen.size !== REQUIRED.length) reasons.push("ci_set_incomplete");

  if (!workbuddy || workbuddy.status !== "ACCEPT" ||
      typeof workbuddy.headSha !== "string" || workbuddy.headSha.toLowerCase() !== headSha.toLowerCase() ||
      typeof workbuddy.baseSha !== "string" || workbuddy.baseSha.toLowerCase() !== baseSha.toLowerCase() ||
      typeof workbuddy.commentId !== "string" || !workbuddy.commentId.trim()) {
    reasons.push("workbuddy_exact_head_acceptance_missing");
  } else {
    integer(workbuddy.observedAt, "workbuddy observedAt");
    if (workbuddy.observedAt > now) reasons.push("future_workbuddy_evidence");
    else if (now - workbuddy.observedAt > maxAgeSeconds) reasons.push("stale_workbuddy_evidence");
  }
  const uniqueReasons = [...new Set(reasons)].sort();
  return {
    decision: uniqueReasons.length ? "BLOCKED" : "ACCEPT",
    headSha: headSha.toLowerCase(),
    baseSha: baseSha.toLowerCase(),
    reasons: uniqueReasons
  };
}
