from a2a_hub.capability_snapshot import build_capability_snapshot, reconcile_capability_snapshot as reconcile


def snap(revision=1, capabilities=None, observed_at=100, expires_at=500, tenant_id="tenant-a"):
    return build_capability_snapshot(tenant_id=tenant_id, agent_id="agent-a", revision=revision,
        observed_at=observed_at, expires_at=expires_at, capabilities=["tasks.send"] if capabilities is None else capabilities)


def test_initial_and_monotonic_advance():
    first = snap()
    assert reconcile(current=None, incoming=first, now=110)["reason"] == "snapshot_created"
    second = snap(2, ["tasks.send", "tasks.stream"], 120)
    assert reconcile(current=first, incoming=second, now=130)["reason"] == "snapshot_advanced"


def test_exact_replay_and_same_revision_conflict():
    current = snap()
    assert reconcile(current=current, incoming=snap(), now=110)["idempotent"] is True
    assert reconcile(current=current, incoming=snap(capabilities=["tasks.delete"]), now=110)["reason"] == "revision_conflict"


def test_stale_gap_identity_and_observation_regression():
    current = snap(2, observed_at=120)
    assert reconcile(current=current, incoming=snap(), now=130)["reason"] == "stale_revision"
    assert reconcile(current=current, incoming=snap(4, observed_at=130), now=130)["reason"] == "revision_gap"
    assert reconcile(current=current, incoming=snap(3, observed_at=130, tenant_id="tenant-b"), now=130)["reason"] == "snapshot_identity_mismatch"
    assert reconcile(current=current, incoming=snap(3, observed_at=110), now=130)["reason"] == "observation_time_regressed"


def test_expiry_future_ttl_and_digest_tampering():
    expired = snap(observed_at=50, expires_at=100)
    assert reconcile(current=None, incoming=expired, now=100)["reason"] == "snapshot_expired"
    assert reconcile(current=None, incoming=snap(observed_at=200), now=100)["reason"] == "snapshot_from_future"
    assert reconcile(current=None, incoming=snap(expires_at=90000), now=100)["reason"] == "snapshot_ttl_exceeds_policy"
    tampered = {**snap(), "capabilities": ["tasks.admin"]}
    assert reconcile(current=None, incoming=tampered, now=110)["reason"] == "snapshot_digest_mismatch"


def test_builder_rejects_duplicate_and_noncanonical_capabilities():
    import pytest
    with pytest.raises(ValueError, match="duplicates"):
        snap(capabilities=["tasks.send", "tasks.send"])
    with pytest.raises(ValueError, match="capability entry"):
        snap(capabilities=[" tasks.send"])
