import test from "node:test";
import assert from "node:assert/strict";
import { planExactHeadJobRecovery, evaluateExactHeadAcceptance } from "./ci-failure-recovery.js";
const sha = "a".repeat(40);
test("retries only failed or cancelled jobs on the exact current SHA", () => {
  const result = planExactHeadJobRecovery({ expectedHeadSha: sha, currentHeadSha: sha, workflowHeadSha: sha, workflowRunId: 10, jobs: [
    { id: 3, conclusion: "success" }, { id: 2, conclusion: "cancelled" }, { id: 1, conclusion: "failure" }, { id: 4, conclusion: null }
  ] });
  assert.deepEqual(result.retryJobIds, [1, 2]);
  assert.equal(result.skipped.length, 2);
});
test("blocks retries when the branch head has moved", () => {
  assert.deepEqual(planExactHeadJobRecovery({ expectedHeadSha: sha, currentHeadSha: "b".repeat(40), workflowHeadSha: sha, workflowRunId: 10, jobs: [{ id: 1, conclusion: "cancelled" }] }), { allowed: false, reason: "head_mismatch", retryJobIds: [], skipped: [] });
  assert.deepEqual(planExactHeadJobRecovery({ expectedHeadSha: sha, currentHeadSha: sha, workflowHeadSha: "b".repeat(40), workflowRunId: 10, jobs: [{ id: 1, conclusion: "cancelled" }] }), { allowed: false, reason: "workflow_head_mismatch", retryJobIds: [], skipped: [] });
});
test("acceptance requires all three exact-head CI checks and WorkBuddy verdict", () => {
  const green = { headSha: sha, conclusion: "success" };
  assert.deepEqual(evaluateExactHeadAcceptance({ expectedHeadSha: sha, currentHeadSha: sha, python: green, javascript: green, safetyGuard: green, workbuddy: { headSha: sha, status: "ACCEPT", commentId: 1234567 } }), { status: "ACCEPT", reasons: [] });
  assert.equal(evaluateExactHeadAcceptance({ expectedHeadSha: sha, currentHeadSha: sha, python: green, javascript: green, safetyGuard: green }).status, "BLOCKED");
  assert.equal(evaluateExactHeadAcceptance({ expectedHeadSha: sha, currentHeadSha: sha, python: green, javascript: { ...green, headSha: "b".repeat(40) }, safetyGuard: green, workbuddy: { headSha: sha, status: "ACCEPT", commentId: "1234567" } }).status, "BLOCKED");
});
test("rejects malformed job identities and duplicate IDs", () => {
  assert.throws(() => planExactHeadJobRecovery({ expectedHeadSha: sha, currentHeadSha: sha, workflowHeadSha: sha, workflowRunId: 1, jobs: [{ id: 1, conclusion: "cancelled" }, { id: 1, conclusion: "failure" }] }), /duplicate/);
  assert.throws(() => planExactHeadJobRecovery({ expectedHeadSha: sha, currentHeadSha: sha, workflowHeadSha: sha, workflowRunId: 1, jobs: [{ id: 0, conclusion: "failure" }] }), /job/);
});
