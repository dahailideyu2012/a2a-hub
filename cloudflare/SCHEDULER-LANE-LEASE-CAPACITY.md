# Scheduler lane lease capacity (T1642–T1644)

Read-only snapshot of leased work by the five fixed lanes. Separates unexpired and expired leases and reports aggregate lease age and expiry bounds. The optional lane filter is allowlisted and bound; output is capped at five rows. Worker identities, task identifiers, lease tokens, payloads and tenant data are not selected.

Validation: `node --test cloudflare/scheduler-lane-lease-capacity.test.mjs` and `pytest -q tests/test_scheduler_lane_lease_capacity_sqlite.py`.
