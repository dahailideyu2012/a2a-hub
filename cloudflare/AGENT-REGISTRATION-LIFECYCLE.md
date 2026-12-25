# T1948–T1952 — Agent registration lifecycle

Adds a tenant-bound transition evaluator for registration, activation, heartbeat, suspension and revocation. Identity is immutable across revisions; updates must advance exactly one revision; heartbeat time cannot regress; future timestamps are bounded by an explicit clock-skew allowance; and registration expiry is bounded by policy.

An exact same-revision replay is idempotent only when the operation and state tuple match. Invalid, expired or cross-tenant transitions fail closed.

Boundary: pure in-memory policy only. It does not authenticate remote Agent Cards, poll Agents, persist registry rows or perform routing. A durable caller must commit the returned state with an atomic compare-and-swap over tenant ID, Agent ID and current revision, then verify the affected-row count.
