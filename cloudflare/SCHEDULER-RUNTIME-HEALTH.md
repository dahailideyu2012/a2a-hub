# Unified scheduler runtime health snapshot (T1615–T1617)

Internal read-only operational snapshot combining task-state aggregates, open alert counts and the last 24 hours of attempt outcomes for the five fixed lanes. It returns exactly five lane rows, including zero-filled lanes, plus aggregate totals. It reports no task identifiers, keys, payloads, descriptions, lease owners/tokens or error details.

The as-of clock is validated before database access. All three queries are aggregate-only and bounded by the five-lane domain and fixed outcome/severity sets. No route, mutation, migration, cron or production access is added.

Validation: `node --test cloudflare/scheduler-runtime-health.test.mjs` and `pytest -q tests/test_scheduler_runtime_health_sqlite.py`.
