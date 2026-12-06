# Tenant-scoped Message API

This module adds message submission, retrieval, pagination, and cancellation on top of the D1 commercial schema and transactional outbox.

## Routes

- `POST /v1/messages` — submit a message; requires `messages:send`.
- `GET /v1/messages?conversationId=...&limit=50&cursor=...` — tenant-scoped history; requires `messages:read`.
- `GET /v1/messages/:id` — tenant-scoped retrieval; requires `messages:read`.
- `POST /v1/messages/:id/cancel` — cancel a not-yet-dispatched message; requires `messages:cancel`.

Submission validates active sender/recipient registrations, bounds payloads to 64 KiB, and uses a tenant-scoped idempotency key. A single D1 batch writes the message and its outbox record. Delivery remains at-least-once; consumers must deduplicate by message ID. This module exports a request handler for composition by the Worker; it does not silently replace the existing gateway entrypoint.

Run `npm test` from `cloudflare/`. Remote D1 and Queue behavior remain unverified until exercised in a dedicated non-production environment.
