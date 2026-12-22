# Long-running task lease heartbeat and recovery (T1693–T1697)

The task runtime renews a working task's execution lease while an Agent adapter is running. Renewal is conditional on tenant ID, task ID, current lease token, working state, and an unexpired lease. The expiry is extended monotonically and the update timestamp is refreshed.

If renewal returns zero rows or the database call fails, the runtime aborts the outbound adapter signal and treats the lease as lost. A worker that no longer owns the lease must not write a completed/failed result. The existing claim path can reclaim an expired working task with a new lease token; old workers are fenced from committing after that reclaim.

Adapters receive the runtime signal and combine it with their own request timeout. The default renewal cadence is one third of the lease duration; tests may inject a shorter interval to exercise the heartbeat deterministically.

Validation:
- `node --test cloudflare/task-runtime.test.mjs`
- Migration-backed task lifecycle, expiry recovery, and stale-token probes.
