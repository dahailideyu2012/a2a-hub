# Scheduler throughput series

Read-only daily time series of scheduler attempt outcomes.

- UTC daily buckets grouped by lane and persisted attempt outcome.
- Bounded lookback of 1–90 days, with an injectable Unix timestamp for deterministic tests.
- Reports completed attempts, retries/lease expirations and terminal failures.
- One parameterized SELECT against the append-only attempt ledger.
- Excludes task keys, payloads, tenant information, error codes and lease credentials.

This internal report does not affect scheduling, retry policy or task state.
