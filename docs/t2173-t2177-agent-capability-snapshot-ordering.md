# T2173–T2177 — Remote Agent capability snapshot ordering

## Purpose
Provide deterministic acceptance rules for remote Agent capability snapshots before a registry caller persists them.

## Contract
- Tenant and Agent IDs, snapshot versions, timestamps, age limits, and SHA-256 digests are validated.
- Future, stale, expired, or malformed snapshots fail closed.
- Lower versions are stale; equal version plus equal digest is idempotent; equal version plus a different digest is a conflict.
- Only a strictly newer valid snapshot is proposed for acceptance.

## Production boundary
The registry caller must scope reads and conditional writes by tenant and Agent, then atomically compare the stored version before replacing the snapshot. This policy does not fetch remote capabilities, authenticate peers, resolve races, or persist registry state.
