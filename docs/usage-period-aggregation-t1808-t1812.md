# Usage period aggregation primitive (T1808–T1812)

A deterministic, side-effect-free aggregation helper validates a bounded UTC period, tenant-scoped event identities, request idempotency, safe integer units, and per-metric totals. Exact duplicate event replays are counted once; conflicting event/request identity reuse is rejected. Results are sorted deterministically.

This helper does not read or write D1, enforce plan quotas, close invoices, or depend on the D1 billing reconciliation work. Persistence and invoice integration remain separate.
