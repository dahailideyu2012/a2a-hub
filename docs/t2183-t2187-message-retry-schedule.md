# T2183–T2187 — Bounded message retry schedule

## Purpose
Calculate a deterministic retry time after a failed message delivery while respecting attempt and message-lifetime limits.

## Contract
- Tenant/message identifiers, counters, timestamps, and delay limits are validated.
- Backoff doubles with saturation at the configured maximum; arithmetic is bounded and safe-integer checked.
- Retries stop when the attempt budget is exhausted or the next retry would reach/exceed the message deadline.
- The result is a proposal only and has no queue or delivery side effects.

## Production boundary
The dispatcher must persist the retry state and publish through an outbox/transactional queue boundary. It must re-check message state and tenant scope before publication; this policy does not provide jitter, durable scheduling, or exactly-once delivery.
