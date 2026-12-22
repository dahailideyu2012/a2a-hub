# Subscription provider-event ordering (T1669–T1671)

Verified subscription webhooks now carry the provider's event creation timestamp into the subscription snapshot. The snapshot stores the latest applied provider timestamp.

A webhook older than the snapshot is not allowed to update plan or status. Its event ID and payload digest are still recorded in the append-only provider event ledger with `stale_provider_event` rejection, preserving replay and audit behavior. Equal or newer provider timestamps remain eligible, subject to the existing status-transition and tenant-activity fences.

The local receipt time remains separate from provider event time. Existing subscriptions are backfilled with zero, so the first verified event can advance them without a destructive data migration.

Validation:
- `node --test cloudflare/subscription-billing.test.mjs cloudflare/billing-webhook.test.mjs`
- `pytest -q tests/test_cloudflare_subscription_event_order_sqlite.py`
