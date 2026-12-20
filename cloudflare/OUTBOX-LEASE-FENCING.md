# Cloudflare Queue outbox lease fencing

Both `delivery_outbox` and `task_outbox` use a 120-second dispatch lease. A lease is not an exactly-once delivery guarantee: a slow sender can still finish an external Queue send after its lease expires, so consumers must remain idempotent.

## Fencing contract

Before any outbox claim, the dispatcher validates `now` as a non-negative safe integer and computes lease/retry deadlines with checked safe-integer addition. It validates the maximum retry horizon before claiming or sending, so timestamp overflow cannot leave a row claimed or an external send performed without a representable retry deadline. Enqueue and health timestamps are validated before database access.

1. Claiming a due or expired row sets `status='dispatching'`, advances `attempts`, sets `lease_until`, and generates a fresh 128-bit hexadecimal `lease_token` in SQLite.
2. The claim query returns that token with the outbox payload.
3. A dispatcher may mark the row dispatched, retry it, or dead-letter it only when both the row ID and its exact lease token still match.
4. A stale worker whose lease has been reclaimed updates zero rows and reports `lease_lost`; it cannot erase or overwrite the newer worker's lease.
5. Successful or failed finalization clears both `lease_until` and `lease_token`.

Migration `0006_outbox_lease_fencing.sql` adds nullable tokens without rewriting existing rows. An old in-flight lease with a null token is eligible for reclaim only after its existing `lease_until` expires.

## Verification

- Node contract tests assert claim-token generation and token-bound success/failure updates for both dispatchers.
- `tests/test_cloudflare_outbox_lease_fencing.py` executes the exact production SQL against SQLite after applying migrations 0001–0006. It checks lease expiry, token rotation, stale success fencing, and stale failure fencing.
- Cloudflare D1 and Queue runtime behavior remains unverified until tested in isolated staging.
