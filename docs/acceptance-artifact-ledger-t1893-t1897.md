# T1893–T1897 — Append-only acceptance artifact ledger

Adds a D1-backed child ledger for exact acceptance evidence artifacts. Each manifest item records an artifact key, SHA-256, byte size, media type, and observation time against an existing acceptance evidence row. Writes are batched; exact duplicate keys are idempotent, while reuse of a key with different digest/size/media type is rejected by a SQLite trigger. Updates and deletes are rejected, and the evidence foreign key prevents orphan artifacts.

This module does not download GitHub artifacts, authenticate CI provenance, compute archive hashes, or establish WorkBuddy identity. Those upstream checks must be completed before the verified manifest is appended. Real SQLite tests apply migrations 0001 onward with foreign keys enabled and verify append-only, conflict, idempotency, and FK behavior.
