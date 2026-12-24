# Provider billing event replay policy (T1858–T1862)

Adds a pure provider-local event replay classifier. It recognizes exact duplicate events, rejects event-ID reuse with a different payload digest, ignores events older than the provider watermark, and uses a deterministic event-ID tie-break for equal timestamps.

This helper does not persist event IDs or watermarks, verify webhook signatures, update subscriptions, or provide transaction atomicity. Production integration must verify the provider signature first and persist the event ledger plus entitlement snapshot in one tenant/provider-scoped atomic transaction.
