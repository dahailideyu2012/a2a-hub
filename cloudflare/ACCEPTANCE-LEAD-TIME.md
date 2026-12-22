# Acceptance evidence lead-time report (T1624–T1626)

Read-only report over the append-only acceptance evidence ledger, grouped by PR number and exact head/base SHA. It measures elapsed time from first check in the selected window to the first accepted record, and reports check count and final classification. The window is half-open and limited to 30 days; output is capped at 200 exact-head groups.

The query never selects evidence details JSON or WorkBuddy comment IDs. Time bounds and limit are validated before DB access. No route, mutation, migration, cron or production access is added.

Validation: `node --test cloudflare/acceptance-lead-time.test.mjs` and `pytest -q tests/test_acceptance_lead_time_sqlite.py`.
