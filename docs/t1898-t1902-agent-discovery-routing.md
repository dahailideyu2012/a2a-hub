# T1898–T1902 — Tenant-scoped Agent discovery routing

Implements a deterministic routing selector over already-discovered candidate snapshots. Candidates must belong to the requesting tenant, be enabled, have a non-negative, fresh, non-future observation timestamp, and satisfy every requested skill. Ranking is stable by recency and then Agent ID; the selector returns a deliberately narrow projection and does not leak arbitrary candidate metadata.

Boundary: this is a pure selection module. It does not fetch Agent Cards, authenticate remote peers, persist snapshots, poll registries, or dispatch tasks. Those operations remain separate integration responsibilities. Tests cover cross-tenant exclusion, stale/future/negative/disabled candidates, required-skill matching, deterministic ties, and input bounds.
