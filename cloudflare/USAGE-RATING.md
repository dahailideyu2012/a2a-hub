# T1933–T1937 — Deterministic usage rating

Adds integer-minor-unit usage quoting with explicit included units, basis-point discount and tax calculations, exact quote reconciliation, and safe aggregation across unique usage events in one currency. BigInt intermediates prevent floating-point rounding and reject totals outside JavaScript's safe integer range.

Boundary: pure rating and reconciliation logic only. It does not persist usage, create invoices, apply payment-provider events, or perform atomic D1/SQLite transactions. Durable billing integration must insert the event, enforce tenant/event idempotency, and update invoice balances in one transaction with real migration and foreign-key tests.
