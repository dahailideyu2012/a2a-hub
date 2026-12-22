"""Deny-by-default tenant and action authorization primitives."""
from __future__ import annotations
from dataclasses import dataclass


@dataclass(frozen=True)
class Principal:
    subject_id: str
    tenant_id: str
    scopes: frozenset[str]


@dataclass(frozen=True)
class Resource:
    resource_id: str
    tenant_id: str


@dataclass(frozen=True)
class AuthorizationDecision:
    allowed: bool
    reason: str


def authorize(principal: Principal, resource: Resource, action: str) -> AuthorizationDecision:
    """Authorize exact tenant + exact action scope; wildcard is action-local only."""
    if not principal.subject_id or not principal.tenant_id or not resource.resource_id or not resource.tenant_id:
        return AuthorizationDecision(False, "missing_identity")
    if not action or action.strip() != action or ":" in action or "*" in action:
        return AuthorizationDecision(False, "invalid_action")
    if principal.tenant_id != resource.tenant_id:
        return AuthorizationDecision(False, "tenant_mismatch")
    if action in principal.scopes or f"{action}:*" in principal.scopes:
        return AuthorizationDecision(True, "scope_granted")
    return AuthorizationDecision(False, "scope_missing")
