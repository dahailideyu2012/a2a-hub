# Scheduler alert churn report (T1621–T1623)

Read-only daily aggregation of the append-only scheduler alert event ledger. Groups opened, updated and resolved events by fixed lane, alert type and UTC day. The query is bounded to 30 days and 2,400 groups; output excludes alert keys and all task identifiers or payloads.

Clock range, lane, alert type and limit are validated before DB access. No route, mutation, migration, cron or production access is added.

Validation: `node --test cloudflare/scheduler-alert-churn.test.mjs` and `pytest -q tests/test_scheduler_alert_churn_sqlite.py`.
