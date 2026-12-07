# Unified Cloudflare API Gateway

The Worker routes first-party API traffic locally, before the legacy `HUB_ORIGIN` reverse-proxy fallback.

## Public routes

| Route | Module | Required API-key scope |
|---|---|---|
| `/v1/api-keys`, `/v1/api-keys/:id` | API key lifecycle | `keys:read` / `keys:write` |
| `/v1/agents`, `/v1/agents/:id` | Agent registry | `agents:read` / `agents:write` |
| `/v1/messages`, `/v1/messages/:id` | Message API | `messages:send`, `messages:read`, `messages:cancel` |
| `/v1/a2a/tasks`, `/v1/a2a/tasks/:id` | A2A Task API | `tasks:write`, `tasks:read`, `tasks:cancel` |
| `/v1/usage` | Usage metering | `usage:read` |
| `/v1/sessions/:id/*` | Durable Object session coordinator | `sessions:read`, `sessions:write` |
| `/mcp` | Stateless MCP JSON-RPC tool adapter | Per-tool scopes |

Monthly usage quotas are enforced in the same D1 batch as message and task acceptance: the usage reservation is inserted first, and the message/task plus its outbox row are inserted only when that reservation exists. A new message/task that exceeds the tenant plan allowance is rejected with HTTP 429; idempotent retries reuse the original usage reservation and do not double-charge. Usage event types include `message.accepted` and `task.submitted`. API key creation returns the raw credential once; list responses never include key hashes or raw secrets. Key creation cannot delegate scopes beyond the caller’s own scopes unless the caller has `keys:admin` or `*`. Revocation is tenant-scoped. All API requests require `Authorization: Bearer a2a_live_…`. After authentication, the Worker applies a tenant-wide fixed-window limit (default 120 requests/minute, configurable with `API_RATE_LIMIT_PER_MINUTE`). Every routed API response includes `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`; denied requests return 429 with `Retry-After` and remaining set to zero. Tenant identity is derived from the API key record, not from a client-supplied tenant header. Agent session routes additionally require an active tenant-owned Agent ID; the Worker derives the DO name using encoded tenant and session components and injects verified identity headers.

## Bindings and readiness

- `GET /edge-health` is a liveness probe and remains available while dependencies are unavailable.
- `GET /edge-ready` is a readiness probe. It returns 200 only when the D1 database, Agent Sessions Durable Object namespace, both Queue producers, and both private handler service bindings are present; otherwise it returns 503 with boolean checks only (no identifiers or secrets).
- The deployment must configure the `DELIVERY_HANDLER` and `TASK_HANDLER` service bindings to the intended private handler Workers. The repository deliberately does not invent their deployed service names; configure those names in the deployment environment before declaring the edge ready.

The deployment must provide the existing `A2A_HUB_DB` D1 binding and configure `AGENT_SESSIONS` as the Durable Object namespace declared in `wrangler.toml`. The Worker exports `AgentSessionCoordinator`. A one-minute Cron trigger schedules both message and task outbox dispatch and removes rate-limit buckets older than 24 hours. The Worker schedules both message and task outbox dispatch. The `TASK_QUEUE` consumer forwards to the configured `TASK_HANDLER` service binding at `/v1/internal/tasks/execute`; that execution adapter must be private to the service-binding path, validate the internal queue marker, and implement Agent-specific delivery. Queue delivery is at-least-once: if Queue send succeeds but the D1 acknowledgement update fails, the lease can expire and the same `outboxId` can be sent again. The execution adapter must deduplicate by `outboxId` or `taskId`. Non-2xx handler responses are retried; if no handler is bound, the consumer retries rather than silently acknowledging tasks. Handler response bodies are explicitly canceled after status inspection so unused response streams do not accumulate in queue consumers.

The D1 binding is intentionally not assigned a database ID in this repository; bind the intended non-production database through the deployment environment. Do not apply migrations to production as part of this PR.

## Migration order

Apply `0001_commercial_core.sql`, then `0002_delivery_outbox.sql`, then `0003_a2a_tasks.sql`, then `0004_task_outbox.sql`, then `0005_api_rate_limits.sql`. Local SQLite verification must enable foreign keys explicitly before applying migrations.

## MCP compatibility boundary

The MCP endpoint implements a stateless Streamable HTTP POST profile: clients must send `Accept: application/json, text/event-stream`; non-initialize requests must include a supported `MCP-Protocol-Version`; responses echo the negotiated protocol version. GET returns 405 because this server does not emit server-initiated messages or maintain SSE streams. It intentionally omits `Mcp-Session-Id`, stateful sessions, OAuth discovery and resource subscriptions; do not advertise those capabilities.

The dependency-free JavaScript client is documented in [JavaScript SDK](javascript-sdk.md) and lives at `sdk/javascript/client.js`.

## Verification

Run `cd cloudflare && npm test`. CI runs JavaScript syntax checks and the Cloudflare Node contract suite on the head tree and PR merge tree. Real Cloudflare D1, Durable Objects, Queues and production bindings still require isolated Wrangler/staging verification.
