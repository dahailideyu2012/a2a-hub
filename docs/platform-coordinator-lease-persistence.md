# Platform coordinator lease persistence

platform_coordinator_leases stores coordinator ownership independently of process memory. Acquisition is a conditional upsert that succeeds only when no lease exists or the prior lease has expired; every takeover increments a monotonic generation and rotates the opaque token. Renew/release require exact owner, token and generation, and renewal cannot exceed the absolute max_until ceiling. platform_scheduler_alarms persists generation-aware alarm schedules and claims due alarms with a bounded conditional update, allowing restart recovery without treating an in-memory timer as durable state.

This PR adds storage primitives only; it does not bind a Durable Object class or deploy Cloudflare configuration. The next integration step wires these functions into the coordinator's alarm lifecycle. SQLite tests cover contention, stale generations and duplicate alarm firing.
