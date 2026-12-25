from a2a_hub.api_key_authorization import evaluate_api_key_access


def credential(**changes):
    value = {"status": "active", "tenant_id": "tenant-a", "audience": "a2a-api",
             "not_before": 10, "expires_at": 100, "scopes": ["tasks.read", "tasks.execute"]}
    value.update(changes)
    return value


def evaluate(**changes):
    args = {"credential": credential(), "tenant_id": "tenant-a", "audience": "a2a-api",
            "required_scopes": ["tasks.execute"], "now": 50}
    args.update(changes)
    return evaluate_api_key_access(**args)


def test_accepts_active_key_with_matching_tenant_audience_and_scope():
    assert evaluate()["allowed"] is True


def test_rejects_cross_tenant_audience_and_inactive_credentials():
    assert evaluate(tenant_id="tenant-b")["reason"] == "credential_tenant_mismatch"
    assert evaluate(resource_tenant_id="tenant-b")["reason"] == "cross_tenant_resource_denied"
    assert evaluate(audience="admin-api")["reason"] == "credential_audience_mismatch"
    assert evaluate(credential=credential(status="revoked"))["reason"] == "credential_inactive"


def test_enforces_validity_window_and_required_scopes():
    assert evaluate(now=9)["reason"] == "credential_not_yet_valid"
    assert evaluate(now=100)["reason"] == "credential_expired"
    result = evaluate(required_scopes=["tasks.execute", "billing.write"])
    assert result["reason"] == "scope_missing"
    assert result["missing_scopes"] == ["billing.write"]


def test_rejects_duplicate_or_malformed_scope_claims():
    import pytest
    assert evaluate(credential=credential(scopes=["tasks.read", "tasks.read"]))["reason"] == "credential_scopes_invalid"
    with pytest.raises(ValueError, match="duplicates"):
        evaluate(required_scopes=["tasks.read", "tasks.read"])
