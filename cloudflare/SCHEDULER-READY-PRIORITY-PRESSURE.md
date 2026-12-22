# Scheduler ready-queue priority pressure (T1633–T1635)

Read-only snapshot of due-ready tasks grouped by the five fixed lanes and four priority bands (urgent, high, normal, low). It reports counts and aggregate queue ages, including oldest available time, average age and maximum age. The output is capped at 20 groups.

Only aggregate values are selected. Task IDs/keys, titles, descriptions, payloads, tenant data and lease credentials are excluded. The clock and optional lane are validated before DB access; the lane is allowlisted and bound. No route, mutation, migration, cron or production access is added.

Validation: `node --test cloudflare/scheduler-ready-priority-pressure.test.mjs` and `pytest -q tests/test_scheduler_ready_priority_pressure_sqlite.py`.
