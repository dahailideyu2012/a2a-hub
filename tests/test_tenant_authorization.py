from a2a_hub.authorization import Principal, Resource, authorize

def test_same_tenant_requires_exact_action_scope():
    p = Principal("u1", "t1", frozenset({"task:read"}))
    r = Resource("task1", "t1")
    assert authorize(p, r, "task:read").allowed
    assert not authorize(p, r, "task:delete").allowed

def test_cross_tenant_denied_even_with_scope():
    p = Principal("u1", "tenant-a", frozenset({"task:read", "task:*"}))
    assert authorize(p, Resource("task", "tenant-b"), "task:read").reason == "tenant_mismatch"

def test_missing_identity_and_malformed_action_fail_closed():
    assert not authorize(Principal("", "t", frozenset({"read"})), Resource("r", "t"), "read").allowed
    assert not authorize(Principal("u", "t", frozenset({"*"})), Resource("r", "t"), "*").allowed


def test_action_local_wildcard_grants_only_its_resource_family():
    p = Principal("u1", "t1", frozenset({"task:*"}))
    r = Resource("task1", "t1")
    assert authorize(p, r, "task:read").allowed
    assert not authorize(p, r, "billing:read").allowed
