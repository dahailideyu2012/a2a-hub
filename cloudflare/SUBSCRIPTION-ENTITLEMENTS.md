# T1958–T1962 — Subscription entitlement evaluation

Evaluates tenant subscription access against a feature key, current billing period, subscription status, trial end, optional past-due grace and feature quota. Metered limits use non-negative safe integers. Exact quota exhaustion denies access; unmetered features return a null remaining count.

Past-due access is allowed only while the explicit grace window remains open. A period-end cancellation remains active only until the current period boundary. Invalid or missing subscription data fails closed.

Boundary: pure access evaluation only. It does not authenticate payment-provider events, persist subscription state, create invoices, charge payments or atomically reserve usage. Production metering must reserve/increment usage in a tenant- and period-scoped transaction to prevent concurrent over-consumption.
