"""Fail-closed tenant-bound API key authorization evaluation."""
import re

_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
_SCOPE = re.compile(r"^[a-z][a-z0-9_.:-]{0,127}$")


def evaluate_api_key_access(*, credential, tenant_id, audience, required_scopes, now, resource_tenant_id=None):
    def deny(reason):
        return {"allowed": False, "reason": reason, "missing_scopes": []}
    if not isinstance(tenant_id, str) or not _ID.fullmatch(tenant_id):
        raise ValueError("tenant_id is invalid")
    if resource_tenant_id is not None and resource_tenant_id != tenant_id:
        return deny("cross_tenant_resource_denied")
    if not isinstance(audience, str) or not _ID.fullmatch(audience):
        raise ValueError("audience is invalid")
    if isinstance(now, bool) or not isinstance(now, int) or now < 0:
        raise ValueError("now is invalid")
    if not isinstance(required_scopes, list) or not required_scopes or len(required_scopes) > 64:
        raise ValueError("required_scopes are invalid")
    if any(not isinstance(s, str) or not _SCOPE.fullmatch(s) for s in required_scopes):
        raise ValueError("required scope entry is invalid")
    if len(set(required_scopes)) != len(required_scopes):
        raise ValueError("required_scopes contain duplicates")
    if not isinstance(credential, dict):
        return deny("credential_invalid")
    if credential.get("status") != "active":
        return deny("credential_inactive")
    if credential.get("tenant_id") != tenant_id:
        return deny("credential_tenant_mismatch")
    if credential.get("audience") != audience:
        return deny("credential_audience_mismatch")
    start, expiry = credential.get("not_before"), credential.get("expires_at")
    if any(isinstance(v, bool) or not isinstance(v, int) or v < 0 for v in (start, expiry)):
        return deny("credential_time_invalid")
    if now < start:
        return deny("credential_not_yet_valid")
    if now >= expiry:
        return deny("credential_expired")
    scopes = credential.get("scopes")
    if not isinstance(scopes, list) or any(not isinstance(s, str) or not _SCOPE.fullmatch(s) for s in scopes):
        return deny("credential_scopes_invalid")
    if len(set(scopes)) != len(scopes):
        return deny("credential_scopes_invalid")
    missing = sorted(set(required_scopes) - set(scopes))
    if missing:
        return {"allowed": False, "reason": "scope_missing", "missing_scopes": missing}
    return {"allowed": True, "reason": "authorized", "missing_scopes": []}
