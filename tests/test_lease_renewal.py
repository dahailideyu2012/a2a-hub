from a2a_hub.lease_renewal import decide_lease_renewal


def call(**overrides):
    args = dict(now=80, lease_expires_at=100, renew_before=30, extension=40, total_deadline=130, max_total_deadline=160)
    args.update(overrides)
    return decide_lease_renewal(**args)


def test_renews_only_inside_window_and_respects_total_deadline():
    assert call()["new_expires_at"] == 120
    assert call(now=60)["reason"] == "renewal_not_due"
    assert call(total_deadline=110)["reason"] == "total_deadline_reached"


def test_expired_lease_enters_recovery_and_never_renews():
    result = call(now=100)
    assert result == {"action": "recover", "reason": "lease_expired", "new_expires_at": None}


def test_rejects_invalid_policy_and_types():
    assert call(extension=0)["reason"] == "renewal_policy_invalid"
    assert call(now=True)["reason"] == "time_value_invalid"
