# Lease recovery decision policy (T1813–T1817)

This pure policy evaluates an expired lease using an exact generation fence, attempt budget, and capped exponential retry delay with deterministic jitter. Active leases wait, stale generations are ignored, exhausted attempts are dead-lettered, and retries carry the next attempt and generation.

The module does not acquire or renew leases, write queues, schedule alarms, or recover Workers. A caller must atomically enforce the returned generation before dispatch.
