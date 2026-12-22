import pytest
from a2a_hub.acceptance import Evidence, evaluate_evidence
SHA = "a" * 40

def test_exact_head_fresh_successful_evidence_passes():
    result = evaluate_evidence(SHA, ["python", "js"], [Evidence("python", SHA, "success", 90), Evidence("js", SHA, "success", 95)], now=100)
    assert result.accepted

def test_stale_cancelled_and_wrong_sha_evidence_block():
    result = evaluate_evidence(SHA, ["python", "js", "guard"], [Evidence("python", SHA, "success", 1), Evidence("js", "b" * 40, "success", 99), Evidence("guard", SHA, "cancelled", 99)], now=100, max_age_seconds=10)
    assert not result.accepted
    assert result.stale == ("python",)
    assert result.mismatched == ("js",)
    assert result.missing == ("guard",)

def test_requires_full_commit_sha():
    with pytest.raises(ValueError):
        evaluate_evidence("abc", [], [], now=1)
