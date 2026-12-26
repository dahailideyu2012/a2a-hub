# T2123–T2127 — Remote Agent heartbeat freshness

Adds a deterministic freshness policy with tenant/Agent identity validation, bounded future-clock tolerance, and heartbeat TTL expiry.

Boundary: this is a pure evaluator. It does not authenticate the Agent, receive heartbeats, persist last-seen state, or alter registry availability. Callers must bind it to an authenticated tenant-scoped registry record and update that record atomically.