# Transactional delivery outbox

The outbox is the durable hand-off between D1 and Cloudflare Queues. Message creation and outbox insertion must be performed in the same D1 batch by the application layer; the helper here provides an idempotent tenant/message outbox insert and bounded dispatcher.

## Delivery guarantees

- Dispatch is **at-least-once**, not exactly-once. A queue send can succeed while the subsequent D1 status update fails; consumers must deduplicate using `outboxId` or `messageId`.
- Retries use capped exponential backoff. After 12 send failures, the outbox row becomes `dead`; it is retained for inspection and manual replay tooling.
- The Queue consumer uses a Cloudflare Service Binding named `DELIVERY_HANDLER`; it does not fetch arbitrary user-provided URLs. Missing bindings and non-2xx responses retry.
- Configure the Queue dead-letter queue at the Cloudflare account level. This PR does not create remote queues or production resources.

## Local validation

```bash
cd cloudflare && npm test
```


## Delivery attempt audit

The Queue consumer requires both `A2A_HUB_DB` and `DELIVERY_HANDLER`; if either binding is absent it retries rather than acknowledging untracked work. Before invoking the private handler it verifies the tenant/message pair, skips messages already in a terminal state, and inserts an idempotent `delivery_attempts` row keyed by `(message_id, attempt_no)`. A successful handler response marks the attempt succeeded and the message delivered in one D1 batch. Non-2xx responses and exceptions record retryable/permanent outcomes; permanent client errors mark the message failed. The private handler receives tenant/message identity and an `Idempotency-Key` equal to the message ID and must deduplicate external side effects: D1 audit cannot make a remote HTTP call exactly-once.
