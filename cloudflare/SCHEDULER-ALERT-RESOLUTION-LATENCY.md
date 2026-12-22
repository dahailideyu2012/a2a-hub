# Scheduler alert resolution latency (T1630–T1632)

Read-only report pairing each alert-open event with the next resolved event for the same internal alert key. It groups resolution duration into fixed bands, including unresolved alerts, by lane and alert type. The half-open observation window is limited to 30 days and output is capped at 25 groups.

The internal alert key is used only inside the SQL join and is never selected or returned. No task identifiers, tenant data, payloads or lease credentials are exposed. Filters are allowlisted and bound; invalid input fails before DB access. No route, mutation, migration, cron or production access is added.

Validation: `node --test cloudflare/scheduler-alert-resolution-latency.test.mjs` and `pytest -q tests/test_scheduler_alert_resolution_latency_sqlite.py`.
