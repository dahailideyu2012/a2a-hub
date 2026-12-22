# Scheduler queue freshness snapshot (T1603–T1605)

`getSchedulerQueueFreshness(db, options)` is a read-only aggregate over `automation_tasks`, grouped by the fixed five lanes and six task states (maximum 30 groups).

It reports task counts, oldest ready timestamp/age, stale-ready counts, overdue lease counts and earliest lease expiry. It does not return task IDs/keys, titles, descriptions, payload JSON, lease owner/token or error text. It never claims, renews, recovers, cancels or mutates tasks.

Inputs are validated before DB access: non-negative safe-integer `now`, `staleAfterSeconds` 30–604800 and optional fixed lane. All filter values are bound. The aggregate is hard-capped at 30 groups.

Verification: `node --test cloudflare/scheduler-queue-freshness.test.mjs`; `pytest -q tests/test_scheduler_queue_freshness_sqlite.py`. SQLite applies migrations 0011 and 0012 in memory and checks stale-ready and overdue-lease counts. No route, migration, cron change or production access.
