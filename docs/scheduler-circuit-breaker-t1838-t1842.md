# Scheduler circuit-breaker policy (T1838–T1842)

Adds a deterministic per-lane circuit-breaker state transition. Consecutive failures open the breaker, cooldown blocks dispatch, a single identified half-open probe may be admitted, stale probe results are ignored, and probe success/failure closes or reopens the breaker.

This is a pure state policy. It does not persist state, coordinate multiple Workers, acquire queue leases, dispatch tasks, or provide distributed mutual exclusion. Production callers must persist transitions atomically and fence probe results by the returned epoch and probe identity.
