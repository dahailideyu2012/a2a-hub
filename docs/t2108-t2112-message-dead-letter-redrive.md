# T2108–T2112 — Message dead-letter redrive eligibility

Adds a deterministic policy gate for redriving dead-letter messages, enforcing dead-letter status, remaining delivery attempts, redrive budget, backoff and message expiry.

Boundary: this does not enqueue, publish, deduplicate provider delivery, mutate attempt counters, or guarantee exactly-once delivery. The message dispatcher must atomically claim the tenant-scoped dead-letter record and increment counters before publishing.