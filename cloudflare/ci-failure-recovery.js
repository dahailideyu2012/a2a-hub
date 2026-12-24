const SHA = /^[a-f0-9]{40}$/i;
function integer(value, name) { if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(name + " is invalid"); }
function validSha(value) { return typeof value === "string" && SHA.test(value); }
export function planExactHeadJobRecovery({ expectedHeadSha, currentHeadSha, workflowHeadSha, workflowRunId, jobs } = {}) {
  if (![expectedHeadSha, currentHeadSha, workflowHeadSha].every(validSha)) throw new TypeError("head SHA is invalid");
  integer(workflowRunId, "workflowRunId");
  if (!Array.isArray(jobs) || jobs.length > 500) throw new TypeError("jobs are invalid");
  if (expectedHeadSha.toLowerCase() !== currentHeadSha.toLowerCase()) return { allowed: false, reason: "head_mismatch", retryJobIds: [], skipped: [] };
  if (expectedHeadSha.toLowerCase() !== workflowHeadSha.toLowerCase()) return { allowed: false, reason: "workflow_head_mismatch", retryJobIds: [], skipped: [] };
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
  if (!validSha(expectedHeadSha) || !validSha(currentHeadSha)) throw new TypeError("head SHA is invalid");
  const expected = expectedHeadSha.toLowerCase();
  const exactHead = expected === currentHeadSha.toLowerCase();
  const exactSuccess = item => !!item && validSha(item.headSha) && item.headSha.toLowerCase() === expected && item.conclusion === "success";
  const ciGreen = [python, javascript, safetyGuard].every(exactSuccess);
  const buddyShaMatches = !!workbuddy && validSha(workbuddy.headSha) && workbuddy.headSha.toLowerCase() === expected;
  const commentIdValid = typeof workbuddy?.commentId === "string"
    ? /^[0-9]{5,}$/.test(workbuddy.commentId)
    : Number.isSafeInteger(workbuddy?.commentId) && workbuddy.commentId >= 10000;
  const buddyAccepted = buddyShaMatches && workbuddy.status === "ACCEPT" && commentIdValid;
  const accepted = exactHead && ciGreen && buddyAccepted;
  return { status: accepted ? "ACCEPT" : "BLOCKED", reasons: [
    ...(!exactHead ? ["head_mismatch"] : []),
    ...(!ciGreen ? ["three_exact_head_ci_required"] : []),
    ...(!buddyAccepted ? ["workbuddy_exact_head_acceptance_required"] : [])
  ] };
}
