# Unified Cloudflare API Gateway

The Worker routes first-party API traffic locally, before the legacy `HUB_ORIGIN` reverse-proxy fallback.

## Public routes

| Route | Module | Required API-key scope |
|---|---|---|
| `/v1/agents`, `/v1/agents/:id` | Agent registry | `agents:read` / `agents:write` |
| `/v1/messages`, `/v1/messages/:id` | Message API | `messages:send`, `messages:read`, `messages:cancel` |
| `/v1/a2a/tasks`, `/v1/a2a/tasks/:id` | A2A Task API | `tasks:write`, `tasks:read`, `tasks:cancel` |
| `/v1/usage` | Usage metering | `usage:read` |
| `/v1/sessions/:id/*` | Durable Object session coordinator | `sessions:read`, `sessions:write` |
| `/mcp` | Stateless MCP JSON-RPC tool adapter | Per-tool scopes |

All API requests require `Authorization: Bearer a2a_live_…`. Tenant identity is derived from the API key record, not from a client-supplied tenant header. Agent session routes additionally require an active tenant-owned Agent ID; the Worker derives the DO name using encoded tenant and session components and injects verified identity headers.

## Bindings

The deployment must provide the existing `A2A_HUB_DB` D1 binding and configure `AGENT_SESSIONS` as the Durable Object namespace declared in `wrangler.toml`. The Worker exports `AgentSessionCoordinator`. Queue bindings and scheduled outbox dispatch remain as previously configured.

The D1 binding is intentionally not assigned a database ID in this repository; bind the intended non-production database through the deployment environment. Do not apply migrations to production as part of this PR.

## Migration order

Apply `0001_commercial_core.sql`, then `0002_delivery_outbox.sql`, then `0003_a2a_tasks.sql`. Local SQLite verification must enable foreign keys explicitly before applying migrations.

## MCP compatibility boundary

The MCP endpoint currently implements a stateless JSON-RPC-over-HTTP subset with `initialize`, `ping`, notifications, `tools/list` and `tools/call`. It is not yet a claim of complete Streamable HTTP conformance: stateful MCP sessions, GET/SSE streams, OAuth discovery and resource subscriptions remain future work.

## Verification

Run `cd cloudflare && npm test`. CI runs JavaScript syntax checks and the Cloudflare Node contract suite on the head tree and PR merge tree. Real Cloudflare D1, Durable Objects, Queues and production bindings still require isolated Wrangler/staging verification.
