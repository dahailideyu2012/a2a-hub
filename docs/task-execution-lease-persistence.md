# Task execution lease persistence

Migration `0014_task_execution_lease_fencing.sql` extends the existing A2A task lease with a monotonic generation, absolute maximum expiry, task deadline and bounded attempt ceiling. `claimTaskExecutionLease` is a single conditional D1 update: only submitted tasks or expired working leases can be claimed. Every claim rotates the opaque token and increments the generation. Renew and completion require the tenant, task, token, generation and unexpired lease to match. `recoverExpiredTaskExecutionLeases` batches task recovery with task-outbox requeue/dead-letter transitions. The module never calls a real Agent or queue; the outbox remains the durable hand-off boundary.

SQLite integration tests apply the actual migration with foreign keys enabled and verify exclusive claim, lease extension bounds, stale worker rejection and referential integrity.
