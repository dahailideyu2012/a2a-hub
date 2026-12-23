# D1 billing event ordering and reconciliation

The ordering ledger gives each provider event a unique provider/event key and records its provider timestamp. The event-ledger insert and subscription snapshot compare-and-set execute in one D1 batch. Snapshot updates are additionally fenced by the subscription's provider, so a valid event from another provider cannot mutate the row. Ordering comparisons are provider-local and use `provider_created_at` with a deterministic provider-event ID tie-break; local `subscriptions.updated_at` is receipt/update time only and is never compared with provider time.

A repeated provider event ID is idempotent only when tenant, subscription and payload digest match. Reuse of an event ID with different content or identity is reported as a provider-event conflict. Stale events remain in the ledger but cannot roll back a newer snapshot. The reconciliation query is tenant-scoped, bounded and computes supersession only against events from the same provider.

The module is an integration primitive and must be wired into the verified webhook path only after provider signature validation and provider-to-subscription mapping have succeeded. It must not be used as an alternative unauthenticated webhook entry point.
