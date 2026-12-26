# T2168–T2172 — Metering event deduplication policy

## Purpose
Classify a metering event against a previously-read idempotency record before the caller attempts durable ingestion.

## Contract
- Tenant, event identifiers, SHA-256 payload digest, timestamps, and deduplication window are validated.
- A new event is accepted; an exact same-tenant event ID and payload digest inside the dedup window is classified as duplicate.
- Reusing an event ID with a different payload is rejected as a conflict.
- Cross-tenant matches, incomplete records, malformed values, and expired retained records fail closed.

## Production boundary
This is a pure classifier over a caller-supplied existing record. It does not query or mutate a ledger, compute the payload digest, or prevent races. Production ingestion must use a tenant-scoped unique constraint and an atomic insert/compare transaction; retention must be at least as long as the contractual retry horizon.
