# T2133–T2137 — Dead-letter eligibility

Adds deterministic dead-letter gates for message expiry, terminal failure, and exhausted retry attempts.

Boundary: this policy does not enqueue, delete, or persist messages. The delivery worker must perform a tenant-scoped atomic transition and preserve the original failure evidence before moving a message to a dead-letter store.