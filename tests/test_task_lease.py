import pytest
from a2a_hub.lease import LeaseConflict, LeaseRegistry

def test_renewal_extends_expiry_without_changing_fence_generation():
    now = [10.0]
    leases = LeaseRegistry(clock=lambda: now[0])
    first = leases.acquire("task", "worker-a", "token-a", 5)
    now[0] = 12
    renewed = leases.renew("task", "worker-a", "token-a", 10)
    assert renewed.expires_at == 22
    assert renewed.generation == first.generation

def test_expired_lease_can_be_recovered_with_new_generation():
    now = [0.0]
    leases = LeaseRegistry(clock=lambda: now[0])
    first = leases.acquire("task", "worker-a", "token-a", 2)
    now[0] = 3
    recovered = leases.recover("task", "worker-b", "token-b", 5)
    assert recovered.generation == first.generation + 1

def test_stale_owner_cannot_renew_after_recovery():
    now = [0.0]
    leases = LeaseRegistry(clock=lambda: now[0])
    leases.acquire("task", "worker-a", "token-a", 1)
    now[0] = 2
    leases.recover("task", "worker-b", "token-b", 5)
    with pytest.raises(LeaseConflict):
        leases.renew("task", "worker-a", "token-a", 5)
