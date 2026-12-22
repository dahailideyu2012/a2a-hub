# T1718–T1722: billing ordering foundation

Adds a deterministic reference ledger for provider event idempotency and stale-event rejection. Ordering uses provider creation time and a stable event-ID tie-breaker; duplicate IDs are idempotent. The module is explicitly an in-memory specification, not production billing persistence. Production integration must use a unique provider-event constraint and a transaction that updates the event ledger and subscription snapshot atomically in the existing SQL/D1 schema.

Validation: `pytest -q tests/test_billing_consistency.py`.