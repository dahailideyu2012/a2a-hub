# Tenant Usage Metering and Quotas

The metering layer records idempotent usage facts and enforces monthly plan allowances at write time. Initial limits are configuration defaults, not commercial commitments: Free 1,000 units/month, Pro 100,000, Business 1,000,000. Product pricing and payment collection are deliberately out of scope.

## API

- `GET /v1/usage` — current tenant's UTC-calendar-month usage; requires `usage:read`.
- `recordUsage(db, input)` — internal metering call for a supported event type and positive unit count.

The quota guard is part of the INSERT statement, so concurrent writers cannot each pass a separate read-then-write check. A tenant/request ID unique constraint makes retries idempotent. Supported event types are message.accepted, message.delivered, task.completed, and agent.execution.

Run `npm test` from `cloudflare/`. Validate plan limits against product economics before offering paid tiers. This module does not integrate a payment provider and does not claim remote D1 concurrency behavior without staging verification.
