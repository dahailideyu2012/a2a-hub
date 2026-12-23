# Deterministic invoice arithmetic (T1793–T1797)

Adds integer-minor-unit invoice line totals, half-open-period proration with deterministic half-up rounding, and currency-consistent invoice aggregation. All products and sums use BigInt internally and reject results outside JavaScript's safe-integer range. No floating-point currency arithmetic is used.

This PR is a standalone calculation primitive. It does not write D1, process provider callbacks, apply taxes/discounts, select currency exponents, or update subscription entitlements. Those policies remain explicit inputs/responsibilities of the billing application layer.
