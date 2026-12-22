# T1713–T1717: tenant authorization foundation

Introduces immutable principal/resource contracts and a deny-by-default authorization decision function. Tenant equality is checked before scopes; cross-tenant access cannot be granted by wildcard scopes. Scope matching is exact, with an action-local `action:*` form only. This is a policy primitive, not yet wired into API middleware, repository queries, or background workers; those integration points require separate review to avoid bypass paths.

Validation: `pytest -q tests/test_tenant_authorization.py`.