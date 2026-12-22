# Scheduler retry recovery latency (T1627–T1629)

Read-only aggregate over retry-scheduled attempt records. It compares the configured retry delay with the observed start time of the next attempt, grouped by the five fixed scheduler lanes. The half-open observation window is limited to seven days and the result is capped at five rows.

The query returns counts and delay aggregates only. Task IDs/keys, tenant data, error codes, payloads and lease credentials are not projected. Lane filters are allowlisted and bound; invalid input is rejected before database access. No route, mutation, migration, cron or production access is added.

Validation: `node --test cloudflare/scheduler-retry-recovery-latency.test.mjs` and `pytest -q tests/test_scheduler_retry_recovery_latency_sqlite.py`.
