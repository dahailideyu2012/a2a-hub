# T1908–T1912 — Provider billing event ordering

Implements provider-scoped replay classification and deterministic ordering. Exact event replay is ignored, same event ID with a different digest is rejected, provider namespace mismatches are rejected, and older timestamps/sequences cannot overwrite newer observations. Equal-time events use sequence and event ID tie-breakers for deterministic processing.

Boundary: this module is a pure ordering policy. It does not authenticate webhook signatures, persist provider cursors, atomically update invoices/subscriptions, or deliver payments. A caller must verify provider authenticity and execute state changes transactionally. Tests cover duplicate/conflict, provider isolation, stale ordering and deterministic ties.
