# T1913–T1917 — Scheduler recovery and retry policy

Adds deterministic lease-expiry recovery decisions, capped exponential retry delay, attempt-budget exhaustion, and dispatch readiness checks for task dependencies. Retry timestamps are safe-integer checked and the helper never retries a live lease or a non-leased task.

Boundary: this is a pure policy module. It does not scan or mutate D1 rows, acquire distributed locks, renew leases, run Worker alarms, or guarantee exactly-once execution. Durable recovery must be wired to the accepted generation-fenced scheduler operations in a later integration change. No SQLite persistence claim is made for this pure policy.
