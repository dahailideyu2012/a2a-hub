# T1963–T1967 — Weighted fair dispatch ordering

Adds a deterministic smooth weighted round-robin selector across eligible tenant queues. Per-tenant queue order is priority descending, enqueue time ascending, then task ID. Delayed, dependency-blocked, actively leased, malformed and future-enqueued tasks are excluded. The returned score map is the next scheduling state and must be persisted by the caller.

Boundary: pure in-memory ordering only. It does not persist scores, reserve capacity, claim tasks, create leases or dispatch work. A production caller must update scheduling scores and claim a task atomically with tenant/task/lease-generation predicates, then verify the affected-row count before dispatch.