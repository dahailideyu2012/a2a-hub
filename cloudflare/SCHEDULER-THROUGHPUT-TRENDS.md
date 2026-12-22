# Scheduler throughput trends (T1609–T1611)

Internal read-only query over the append-only `automation_task_attempts` ledger. It groups completed, retry-scheduled, terminal-failure and lease-expiry attempts by fixed lane and UTC time bucket. The window is half-open `[from,to)`, at most seven days; bucket size is 1–24 hours; result rows are capped at 3,500.

Only lane, outcome, bucket start and aggregate duration/count fields are returned. Task keys, error codes, lease data and payloads are never selected. All filters are allowlisted and bound; invalid inputs fail before database access. No route, mutation, migration, cron or production access is added.

Validation: `node --test cloudflare/scheduler-throughput-trends.test.mjs` and `pytest -q tests/test_scheduler_throughput_sqlite.py`.
