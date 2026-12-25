from a2a_hub.acceptance_evidence import verify_acceptance_evidence


SHA = "a" * 40


def bundle():
    return {
        "head_sha": SHA, "created_at": 100,
        "checks": [
            {"name": "python", "head_sha": SHA, "status": "completed", "conclusion": "success", "run_id": 11, "attempt": 1},
            {"name": "javascript", "head_sha": SHA, "status": "completed", "conclusion": "success", "run_id": 12, "attempt": 1},
            {"name": "safety_guard", "head_sha": SHA, "status": "completed", "conclusion": "success", "run_id": 13, "attempt": 2},
        ],
        "workbuddy": {"decision": "ACCEPT", "head_sha": SHA, "p0": 0, "p1": 0, "p2": 0, "reviewed_at": 120},
    }


def test_verifies_complete_exact_head_acceptance_and_digest():
    value = bundle()
    result = verify_acceptance_evidence(value)
    assert result["valid"] is True
    assert result["reason"] == "exact_head_acceptance_verified"
    assert result["digest"] == verify_acceptance_evidence(value)["digest"]


def test_rejects_missing_failed_and_mismatched_ci_evidence():
    value = bundle()
    value["checks"].pop()
    assert verify_acceptance_evidence(value)["reason"] == "checks_incomplete"
    value = bundle()
    value["checks"][0]["head_sha"] = "b" * 40
    assert verify_acceptance_evidence(value)["reason"] == "check_head_mismatch"
    value = bundle()
    value["checks"][1]["conclusion"] = "cancelled"
    assert verify_acceptance_evidence(value)["reason"] == "check_not_successful"


def test_rejects_non_accept_review_and_nonzero_findings():
    value = bundle()
    value["workbuddy"]["decision"] = "BLOCKED"
    assert verify_acceptance_evidence(value)["reason"] == "workbuddy_accept_missing"
    value = bundle()
    value["workbuddy"]["p1"] = 1
    assert verify_acceptance_evidence(value)["reason"] == "workbuddy_findings_present"


def test_rejects_wrong_review_sha_and_invalid_chronology():
    value = bundle()
    value["workbuddy"]["head_sha"] = "b" * 40
    assert verify_acceptance_evidence(value)["reason"] == "workbuddy_head_mismatch"
    value = bundle()
    value["workbuddy"]["reviewed_at"] = 99
    assert verify_acceptance_evidence(value)["reason"] == "review_precedes_evidence"
