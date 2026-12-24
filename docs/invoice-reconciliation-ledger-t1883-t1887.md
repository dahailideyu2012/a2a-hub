# T1883–T1887 — Durable invoice reconciliation ledger

Adds a tenant-scoped, append-only D1 ledger for invoice reconciliation outcomes. Each record is keyed by tenant, provider, provider invoice ID, and caller-supplied idempotency key. Exact replays are idempotent; reusing a key with different expected/provider digests or discrepancy content is rejected as a conflict. The migration enforces tenant foreign keys, JSON validity, status constraints, uniqueness, and no-update/no-delete triggers.

The caller must authenticate the provider event and compute canonical invoice digests before recording the result. This slice does not calculate tax, discounts, currency conversion, issue refunds, mutate subscriptions, or independently authenticate provider callbacks. A real SQLite integration test applies all migrations with foreign keys enabled and verifies uniqueness, tenant FK enforcement, and append-only behavior.
