# D1 billing event ordering and reconciliation

The ordering ledger gives each provider event a unique provider/event key and records its provider timestamp. The event-ledger insert and subscription snapshot compare-and-set execute in one D1 batch. Duplicate IDs are idempotent; stale provider events remain in the ledger but cannot roll back a newer subscription snapshot. The reconciliation query is tenant-scoped and bounded.

The module is an integration primitive and must be wired into the verified webhook path only after the provider's event timestamp and subscription identity are mapped and signature validation has succeeded. It must not be used as an alternative unauthenticated webhook entry point.
