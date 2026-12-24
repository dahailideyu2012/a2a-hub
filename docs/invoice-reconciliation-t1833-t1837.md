# Invoice reconciliation (T1833–T1837)

Adds a side-effect-free invoice comparison primitive. It validates currency codes, unique line identities, non-negative integer minor-unit amounts and totals, then reports deterministic line-level and total discrepancies without coercing currencies or amounts.

This does not call a payment provider, calculate taxes/discounts, write D1, issue refunds, or change subscription entitlements. A production caller must authenticate provider data and persist reconciliation evidence through a separately reviewed idempotent transaction.
