const SHA = /^[a-f0-9]{40}$/i;
function integer(value, name) { if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(name + " is invalid"); }
export function planExactHeadJobRecovery({ expectedHeadSha, currentHeadSha, workflowRunId, jobs } = {}) {
  if (typeof expectedHeadSha !== "string" || !SHA.test(expectedHeadSha) || typeof currentHeadSha !== "string" || !SHA.test(currentHeadSha)) throw new TypeError("head SHA is invalid");
  integer(workflowRunId, "workflowRunId");
  if (!Array.isArray(jobs) || jobs.length > 500) throw new TypeError("jobs are invalid");
  if (expectedHeadSha.toLowerCase() !== currentHeadSha.toLowerCase()) return { allowed: false, reason: "head_mismatch", retryJobIds: [], skipped: [] };
  const seen = new Set(), retryJobIds = [], skipped = [];
  for (const job of jobs) {
    if (!job || !Number.isSafeInteger(job.id) || job.id < 1 || (job.conclusion !== null && job.conclusion !== undefined && typeof job.conclusion !== "string")) throw new TypeError("job is invalid");
    if (seen.has(job.id)) throw new TypeError("duplicate job id");
    seen.add(job.id);
    if (job.conclusion === "failure" || job.conclusion === "cancelled") retryJobIds.push(job.id);
    else skipped.push({ id: job.id, reason: job.conclusion === "success" ? "already_successful" : "not_terminal_failure" });
  }
  return { allowed: true, reason: retryJobIds.length ? "retry_required" : "nothing_to_retry", retryJobIds: retryJobIds.sort((a, b) => a - b), skipped };
}
export function evaluateExactHeadAcceptance({ expectedHeadSha, currentHeadSha, python, javascript, safetyGuard, workbuddy } = {}) {
  if (typeof expectedHeadSha !== "string" || !SHA.test(expectedHeadSha) || typeof currentHeadSha !== "string" || !SHA.test(currentHeadSha)) throw new TypeError("head SHA is invalid");
  const exactHead = expectedHeadSha.toLowerCase() === currentHeadSha.toLowerCase();
  const ciGreen = [python, javascript, safetyGuard].every(item => item && item.headSha?.toLowerCase() === expectedHeadSha.toLowerCase() && item.conclusion === "success");
  const buddyAccepted = !!workbuddy && workbuddy.headSha?.toLowerCase() === expectedHeadSha.toLowerCase() && workbuddy.status === "ACCEPT" && typeof workbuddy.commentId === "string" && /^[0-9]{5,}$/.test(workbuddy.commentId);
  const accepted = exactHead && ciGreen && buddyAccepted;
  return { status: accepted ? "ACCEPT" : "BLOCKED", reasons: [
    ...(!exactHead ? ["head_mismatch"] : []),
    ...(!ciGreen ? ["three_exact_head_ci_required"] : []),
    ...(!buddyAccepted ? ["workbuddy_exact_head_acceptance_required"] : [])
  ] };
}
