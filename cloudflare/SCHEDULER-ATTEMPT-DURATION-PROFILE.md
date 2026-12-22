# Scheduler attempt duration profile (T1654–T1656)

Read-only seven-day aggregate of attempt execution durations, grouped by fixed lane, persisted outcome and four duration bands. Reports count, average and maximum duration only.

The clock, lane, outcome and result limit are validated before database access. Filters are allowlisted and parameter-bound; output is capped at 25 groups. Task IDs, task keys, error codes and payloads are not selected or returned.

Validation: `node --test cloudflare/scheduler-attempt-duration-profile.test.mjs` and `pytest -q tests/test_scheduler_attempt_duration_profile_sqlite.py`.
