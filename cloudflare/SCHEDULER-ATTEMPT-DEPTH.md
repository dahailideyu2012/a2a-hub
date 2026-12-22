# Scheduler attempt-depth profile (T1618–T1620)

Read-only aggregate over attempt history grouped by fixed lane, outcome and bounded attempt number. It reports attempt and distinct-task counts plus aggregate durations, with a seven-day half-open window and a maximum of 240 groups. It does not return task IDs/keys, payloads, error codes or lease credentials.

Inputs are validated before DB access and all filters are bound. No route, mutation, migration, cron or production access is added.

Validation: `node --test cloudflare/scheduler-attempt-depth.test.mjs` and `pytest -q tests/test_scheduler_attempt_depth_sqlite.py`.
