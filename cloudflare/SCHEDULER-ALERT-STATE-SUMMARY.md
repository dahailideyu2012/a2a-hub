# Scheduler alert state summary

Read-only aggregate inventory for the current scheduler alert table.

- Returns a stable five-lane × severity × state matrix (20 combinations).
- Reports alert counts, cumulative occurrences and latest-seen timestamps.
- Supports allowlisted lane, severity and state filters using bound parameters.
- Does not select or return alert keys, task identifiers, tenant data or lease material.
- Uses one SELECT only; no alert evaluation, transition write or notification delivery.

The function is an internal library primitive. It does not expose an HTTP endpoint or change scheduler thresholds.
