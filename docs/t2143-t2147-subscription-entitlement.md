# T2143–T2147 — Subscription entitlement window

Adds a deterministic subscription entitlement classifier for not-yet-active, active, grace-period, suspended, and expired states.

Boundary: this pure helper does not load subscription state, reconcile payments, grant product access, or mutate billing records. Callers must use an authoritative tenant-scoped subscription snapshot and enforce entitlement changes atomically.