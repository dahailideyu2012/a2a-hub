# Scheduler attempt outcome ratio (T1660–T1662)

Read-only thirty-day aggregate by fixed scheduler lane. Reports completed, retry-scheduled, terminal-failure and lease-expiry attempt counts, plus a settled success rate.

Settled success rate is completed attempts divided by completed + terminal-failure + lease-expiry attempts. Retry-scheduled attempts are reported separately and excluded from the settled denominator because they are not terminal outcomes. A lane with no settled attempts returns a null rate.

The half-open time window, allowlisted lane filter and bounded limit are validated before database access; all filters are parameter-bound. No task identifiers, keys or error details are projected.

Validation: `node --test cloudflare/scheduler-attempt-outcome-ratio.test.mjs` and `pytest -q tests/test_scheduler_attempt_outcome_ratio_sqlite.py`.
