import test from "node:test";
import assert from "node:assert/strict";
import { classifyAcceptanceEvidenceFreshness } from "./acceptance-evidence-freshness.js";

const head = "a".repeat(40);
const base = "b".repeat(40);
const input = {
  now: 1000, maxAgeSeconds: 100, headSha: head, baseSha: base,
  checks: ["python", "cloudflare_js", "safety_guard"].map((name, i) => ({
    name, headSha: head, baseSha: base, status: "success", observedAt: 950 + i
  })),
  workbuddy: { status: "ACCEPT", headSha: head, baseSha: base, commentId: "wb-1", observedAt: 960 }
};

test("accepts complete fresh evidence for the exact head and base", () => {
  const result = classifyAcceptanceEvidenceFreshness(input);
  assert.equal(result.decision, "ACCEPT");
  assert.deepEqual(result.reasons, []);
});

test("blocks stale, future, failed and mismatched CI evidence", () => {
  const stale = input.checks.map(x => ({ ...x, observedAt: 1 }));
  assert.ok(classifyAcceptanceEvidenceFreshness({ ...input, checks: stale }).reasons.includes("stale_ci_evidence"));
  const failed = input.checks.map((x, i) => i ? x : { ...x, status: "queued" });
  assert.ok(classifyAcceptanceEvidenceFreshness({ ...input, checks: failed }).reasons.includes("ci_not_successful"));
  const wrongHead = input.checks.map((x, i) => i ? x : { ...x, headSha: "c".repeat(40) });
  assert.ok(classifyAcceptanceEvidenceFreshness({ ...input, checks: wrongHead }).reasons.includes("ci_head_mismatch"));
  const future = input.checks.map((x, i) => i ? x : { ...x, observedAt: 1001 });
  assert.ok(classifyAcceptanceEvidenceFreshness({ ...input, checks: future }).reasons.includes("future_ci_evidence"));
});

test("blocks stale or non-matching WorkBuddy acceptance", () => {
  const stale = { ...input.workbuddy, observedAt: 1 };
  assert.ok(classifyAcceptanceEvidenceFreshness({ ...input, workbuddy: stale }).reasons.includes("stale_workbuddy_evidence"));
  const wrongBase = { ...input.workbuddy, baseSha: "c".repeat(40) };
  assert.ok(classifyAcceptanceEvidenceFreshness({ ...input, workbuddy: wrongBase }).reasons.includes("workbuddy_exact_head_acceptance_missing"));
});

test("rejects incomplete, duplicate and malformed check identities", () => {
  assert.throws(() => classifyAcceptanceEvidenceFreshness({ ...input, checks: input.checks.slice(0, 2) }), /three/);
  assert.throws(() => classifyAcceptanceEvidenceFreshness({ ...input, checks: [input.checks[0], input.checks[0], input.checks[2]] }), /identity/);
  assert.throws(() => classifyAcceptanceEvidenceFreshness({ ...input, headSha: "bad" }), /commit identity/);
});

test("classifies stale base evidence as blocked", () => {
  const checks = input.checks.map(x => ({ ...x, baseSha: "c".repeat(40) }));
  assert.ok(classifyAcceptanceEvidenceFreshness({ ...input, checks }).reasons.includes("ci_base_mismatch"));
});
