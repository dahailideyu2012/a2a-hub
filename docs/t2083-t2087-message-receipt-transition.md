# T2083–T2087 — Message receipt transition

Adds a deterministic receipt state machine for queued, sent, delivered, read, and failed messages. It allows only declared forward transitions, treats exact status replay as idempotent, and requires remaining attempt budget before requeueing a failed message.

Boundary: this policy does not send messages, persist receipts, deduplicate provider callbacks, or provide transactional outbox guarantees. Callers must scope state by tenant/message and apply transitions with an atomic compare-and-set.
