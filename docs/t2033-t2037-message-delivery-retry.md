# T2033–T2037 — Deterministic message delivery retry planner

Adds a deterministic retry planner for message delivery outcomes.

- Separates delivered, permanent failure and retryable failure outcomes.
- Enforces attempt budgets and bounded exponential backoff.
- Uses stable message/attempt-derived jitter rather than runtime randomness.
- Honors retry-after hints without exceeding the configured maximum delay.
- Rejects invalid identifiers, unsafe integer inputs and timestamp overflow.

Boundary: no message sending, receipt persistence, retry scheduling, delivery lease or dead-letter write is implemented. The caller must persist the planned retry atomically with delivery state. No database persistence is implemented here.
