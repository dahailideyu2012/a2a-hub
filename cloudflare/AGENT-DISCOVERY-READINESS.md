# T1923–T1927 — Tenant-scoped Agent readiness

Adds a deterministic readiness evaluator and candidate ranking layer over already-discovered Agent snapshots. Dispatch eligibility requires exact tenant ownership, active status, a fresh non-future heartbeat, expired/no cooldown, and available concurrency capacity. Ranking prefers available slots, then heartbeat recency, then Agent ID.

Boundary: pure in-memory policy only. It does not fetch or authenticate remote Agent Cards, persist heartbeats, reserve task capacity, or dispatch work. Callers must perform an atomic capacity reservation after selection; this function is not a distributed lock. Malformed peer snapshots fail closed without hiding other valid candidates.
