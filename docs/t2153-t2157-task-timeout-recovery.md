# T2153–T2157 — Task timeout recovery eligibility

## Purpose
Classify whether a claimed/running task whose execution lease has expired may enter a recovery attempt.

## Contract
- Requires a valid tenant/task identity, safe-integer timestamps and bounded attempt/recovery counters.
- Terminal task states, cancellation requests, task deadline expiry, active leases, and exhausted attempt/recovery budgets fail closed.
- A recoverable result returns the next attempt and recovery count; it does not mutate either counter.

## Production boundary
The scheduler must atomically claim recovery with task status, lease generation/token, cancellation state, and counters in one conditional transaction. This module does not enqueue work, renew leases, or guarantee exactly-once execution.
