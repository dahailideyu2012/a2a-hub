# Scheduler alert threshold headroom (T1645–T1647)

Read-only aggregate of currently open scheduler alerts grouped by lane, alert type and severity. Reports alert count, minimum remaining threshold headroom, summed current/threshold values and maximum pressure percentage. A negative headroom means at least one open alert is beyond its threshold.

Lane and alert-type filters are allowlisted and bound. Output is capped at 25 groups. The query never selects the internal alert key, task identifiers, lease credentials or payloads. No route or scheduler behavior is changed.

Validation: `node --test cloudflare/scheduler-alert-threshold-headroom.test.mjs` and `pytest -q tests/test_scheduler_alert_threshold_headroom_sqlite.py`.
