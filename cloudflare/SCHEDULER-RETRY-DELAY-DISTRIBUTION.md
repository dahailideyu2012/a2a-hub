# Scheduler retry delay distribution (T1657–T1659)

Read-only thirty-day aggregate of persisted retry-scheduled attempts. Groups by fixed scheduler lane and four retry-delay bands, returning counts, average delay and maximum delay.

Only retry_scheduled rows with a non-null retry timestamp not earlier than the attempt finish are included. The time window is half-open. Clock, lane and result limit are validated before database access; filters are parameter-bound and output is capped at 25 groups. Task identifiers, keys and error codes are excluded.

Validation: `node --test cloudflare/scheduler-retry-delay-distribution.test.mjs` and `pytest -q tests/test_scheduler_retry_delay_distribution_sqlite.py`.
