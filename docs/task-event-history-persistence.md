# A2A task event history persistence

Task events are append-only, tenant/task-scoped records with a monotonically allocated sequence, idempotency key and payload digest. The append SQL allocates MAX(sequence)+1 within the same INSERT statement and is serialized by SQLite/D1 write semantics. Exact event-key replay is idempotent; reusing the key with different task or digest is a conflict. Reads are tenant-scoped and bounded by sequence cursor. Event history is evidence, not an authorization source and does not itself change task status.
