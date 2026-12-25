# T2023–T2027 — Remote Agent registration lifecycle

Adds a deterministic policy primitive for tenant-bound remote Agent registration generations and lifecycle transitions.

- Initial registration must be generation 1 and pending.
- Updates advance exactly one generation; exact same-generation replay is idempotent, while stale, conflicting and skipped generations fail closed.
- Revocation is terminal. Disabled-to-active reactivation requires an explicit reactivation flag.
- Identity, status, timestamp, expiry, TTL and clock-skew inputs are validated.

Boundary: no remote authentication, signature verification, registry I/O, database compare-and-swap, heartbeat polling or task dispatch is implemented. The caller must authenticate the source and atomically persist the accepted generation under the tenant/agent key. No SQLite or D1 persistence is implemented here.
