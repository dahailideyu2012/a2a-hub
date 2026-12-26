# Message delivery receipt persistence

message_delivery_receipts stores immutable tenant-scoped receipts linked by the composite tenant/message foreign key. Receipt IDs are idempotency keys; reusing an ID with a different message, status or digest is a conflict. The D1 batch appends the receipt and projects only forward state transitions from accepted/queued to delivered/failed; late receipts cannot downgrade terminal states. Read receipts remain in the receipt ledger without rewriting message delivery status.

The receipt digest must be computed over the canonical authenticated receipt envelope by the caller. This module does not authenticate a remote sender or dispatch queues. SQLite tests enable foreign keys and cover duplicate, conflicting and cross-tenant references.
