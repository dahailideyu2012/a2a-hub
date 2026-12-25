"""Verify exact-HEAD CI and independent WorkBuddy acceptance evidence bundles."""
import hashlib
import json
import re

_SHA = re.compile(r"^[a-f0-9]{40}$")


def verify_acceptance_evidence(bundle):
    def reject(reason):
        return {"valid": False, "reason": reason, "digest": None}
    if not isinstance(bundle, dict):
        return reject("bundle_invalid")
    head = bundle.get("head_sha")
    if not isinstance(head, str) or not _SHA.fullmatch(head):
        return reject("head_sha_invalid")
    checks = bundle.get("checks")
    expected = {"python", "javascript", "safety_guard"}
    if not isinstance(checks, list) or len(checks) != 3:
        return reject("checks_incomplete")
    seen = {}
    for check in checks:
        if not isinstance(check, dict):
            return reject("check_invalid")
        name = check.get("name")
        if name not in expected or name in seen:
            return reject("check_set_invalid")
        if check.get("head_sha") != head:
            return reject("check_head_mismatch")
        if check.get("status") != "completed" or check.get("conclusion") != "success":
            return reject("check_not_successful")
        run_id, attempt = check.get("run_id"), check.get("attempt")
        if isinstance(run_id, bool) or not isinstance(run_id, int) or run_id <= 0:
            return reject("check_run_id_invalid")
        if isinstance(attempt, bool) or not isinstance(attempt, int) or attempt < 1:
            return reject("check_attempt_invalid")
        seen[name] = check
    if set(seen) != expected:
        return reject("checks_incomplete")
    review = bundle.get("workbuddy")
    if not isinstance(review, dict) or review.get("decision") != "ACCEPT":
        return reject("workbuddy_accept_missing")
    if review.get("head_sha") != head:
        return reject("workbuddy_head_mismatch")
    for key in ("p0", "p1", "p2"):
        value = review.get(key)
        if isinstance(value, bool) or not isinstance(value, int) or value != 0:
            return reject("workbuddy_findings_present")
    created, reviewed = bundle.get("created_at"), review.get("reviewed_at")
    if any(isinstance(x, bool) or not isinstance(x, int) or x < 0 for x in (created, reviewed)):
        return reject("evidence_timestamp_invalid")
    if reviewed < created:
        return reject("review_precedes_evidence")
    canonical = json.dumps(bundle, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    return {"valid": True, "reason": "exact_head_acceptance_verified", "digest": digest}
