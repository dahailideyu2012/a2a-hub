# Scheduler lease-expiry outcomes (T1636–T1638)

Read-only, seven-day-bounded aggregate over attempt history. Reports lease-expired, retry-scheduled and terminal-failure counts and attempt durations by fixed scheduler lane. Output is capped at five lane rows. Task identifiers, tenant data, error codes, payloads and lease credentials are not selected. Filters are allowlisted and bound. No routes, mutations, migrations, cron or production access are added.

Validation: `node --test cloudflare/scheduler-lease-expiry-outcomes.test.mjs` and `pytest -q tests/test_scheduler_lease_expiry_outcomes_sqlite.py`.
