# T2158–T2162 — Delivery receipt transition

## Purpose
Provide deterministic receipt application semantics for pending/retryable messages and terminal delivery outcomes.

## Contract
- Receipt, message, and tenant identifiers are strictly validated.
- A repeated receipt ID with the same outcome is idempotent; reuse with a different outcome is rejected.
- Delivered, permanent-failure, and dead-letter states are terminal.
- A retryable failure at the maximum attempt becomes dead-letter state.
- The result is an immutable transition proposal, not a database mutation.

## Production boundary
The message store must atomically compare the current state and receipt identity before persisting the transition. The caller owns durable receipt deduplication, tenant-scoped storage, retry scheduling, and dead-letter publication.
