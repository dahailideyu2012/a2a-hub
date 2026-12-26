# Billing reconciliation persistence

Reconciliation runs are keyed by tenant, provider, period start and source digest, so replaying the same provider export does not create duplicate runs. Items compare internal and provider amounts in integer minor currency units and retain a digest of the normalized evidence. Item rows are append-only; final run counts are derived from stored items and the run can be finalized only once. This module does not call payment providers, issue refunds or mutate invoices/subscriptions.
