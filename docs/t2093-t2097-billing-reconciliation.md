# T2093–T2097 — Billing reconciliation classifier

Adds a deterministic classifier for tenant-scoped aggregate usage totals: exact match, within inclusive tolerance, overbilled, or underbilled. Integer inputs reject booleans, negatives, and unsafe magnitudes.

Boundary: this is an aggregate comparison helper only. It does not read usage ledgers, establish billing-period completeness, generate invoices, mutate balances, issue credits, or settle payments. Callers must reconcile immutable source events and persist a reviewed result before any financial action.
