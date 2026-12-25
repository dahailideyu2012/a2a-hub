from a2a_hub.remote_capability_sync import reconcile_capability_snapshot


def call(**overrides):
    args = dict(current_revision=4, incoming_revision=5, capabilities=[{"name": "chat", "version": "1"}], observed_at=10, expires_at=100, now=20)
    args.update(overrides)
    return reconcile_capability_snapshot(**args)


def test_applies_next_revision_with_stable_digest():
    a, b = call(), call(capabilities=[{"version": "1", "name": "chat"}])
    assert a["accepted"] and a["reason"] == "snapshot_applied"
    assert a["digest"] == b["digest"]


def test_exact_replay_is_idempotent_and_conflict_is_rejected():
    first = call()
    replay = call(current_revision=5, incoming_revision=5, current_digest=first["digest"])
    assert replay["reason"] == "idempotent_replay"
    assert call(current_revision=5, incoming_revision=5, current_digest="0" * 64)["reason"] == "revision_conflict"


def test_rejects_stale_gap_expired_and_duplicate_capabilities():
    assert call(incoming_revision=3)["reason"] == "stale_revision"
    assert call(incoming_revision=7)["reason"] == "revision_gap"
    assert call(expires_at=20)["reason"] == "snapshot_expired"
    assert call(capabilities=[{"name": "x", "version": "1"}, {"name": "x", "version": "2"}])["reason"] == "capability_duplicate"
