# T2193–T2197 — Scheduler tenant admission

## Purpose
Make a deterministic admission decision using a snapshot of global and tenant queue capacity.

## Contract
- Tenant identifiers and all capacity counters/limits are validated as non-negative safe integers.
- Tasks execute immediately when concurrency capacity is available.
- Otherwise, tasks enter the queue only when both global queue capacity and the tenant-specific quota have room.
- Invalid or internally inconsistent capacity snapshots fail closed.

## Production boundary
The scheduler must reserve execution or queue capacity atomically with task insertion, tenant scope, and idempotency key. This policy evaluates a caller-supplied snapshot only; it does not provide reservation, fairness, priority scheduling, or protection against concurrent admission races.
