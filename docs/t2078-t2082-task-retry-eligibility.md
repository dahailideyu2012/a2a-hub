# T2078–T2082 — Task retry eligibility

Adds deterministic retry eligibility gates for retryability, attempt budget, task deadline, active execution lease, and backoff timestamp. The result returns the next attempt number only when all gates pass.

Boundary: this module does not calculate exponential backoff, enqueue retries, acquire/renew leases, mutate task state, or guarantee exactly-once execution. The worker must perform an atomic tenant-scoped state transition and re-check lease ownership before dispatch.
