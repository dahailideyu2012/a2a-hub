# T2148–T2152 — Agent registration lifecycle transition

## Purpose
Provide a deterministic, fail-closed transition evaluator for an Agent registration lifecycle: unregistered to active, active to suspended, suspended to active, and revocation with explicit re-registration.

## Contract
- Inputs include tenant and Agent identifiers, current state, requested action, generation, expected generation, and safe-integer timestamps.
- Register, suspend, resume, and revoke advance the generation exactly once; heartbeat updates freshness without changing generation.
- Heartbeats cannot move backward in time. A stale expected generation is rejected.
- Revocation is terminal until explicit re-registration.
- Results are immutable projections. No registry read/write, authentication, remote discovery, or network operation is performed.

## Production boundary
The caller must perform a tenant-scoped conditional update using the expected generation and persist the returned state atomically. This pure policy does not provide distributed compare-and-swap, credential validation, or cross-tenant storage isolation.
