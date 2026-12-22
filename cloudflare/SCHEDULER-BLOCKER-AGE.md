# Scheduler blocked-task age distribution (T1612–T1614)

Internal read-only aggregate over currently blocked scheduler tasks. Groups by the fixed five lanes and four coarse age bands, returning counts, oldest blocked age and total dependency-edge counts. Maximum 20 groups. It never returns task IDs/keys, dependency keys, descriptions, payloads, lease data or error details.

Clock and lane are validated before DB access; all filters are bound. No route, mutation, migration, cron or production access is added. This is a point-in-time age distribution, not a historical time series.

Validation: `node --test cloudflare/scheduler-blocker-age.test.mjs` and `pytest -q tests/test_scheduler_blocker_age_sqlite.py`.
