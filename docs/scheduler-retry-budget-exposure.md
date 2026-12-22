# Scheduler retry-budget exposure (T1651–T1653)

Read-only aggregate of runnable scheduler tasks (ready or leased) grouped by fixed lane and remaining attempt budget: none left, one left, two left, or three or more left. Reports total count, ready/leased split and oldest update age.

The caller clock, lane and limit are validated before database access. Lane filters are allowlisted and bound; output is capped at 20 groups. No task identifiers, payloads, lease owners or lease tokens are selected or returned. No retry or claim behavior is changed.

Validation: `node --test cloudflare/scheduler-retry-budget-exposure.test.mjs` and `pytest -q tests/test_scheduler_retry_budget_exposure_sqlite.py`.
