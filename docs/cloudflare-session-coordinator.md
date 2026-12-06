# Durable Agent Session Coordinator

The Durable Object owns one logical session's presence, heartbeat lease, monotonically increasing event sequence, and replay-safe event journal. The caller must resolve the object ID using a tenant-qualified name and invoke it only through an authenticated Worker service binding.

## Internal routes

- `POST /sessions/:sessionId` — create a new session; an existing ID returns 409 and is never reset.
- `POST /sessions/:sessionId/heartbeat` — renew online presence.
- `POST /sessions/:sessionId/events` — append an idempotent event.
- `GET /sessions/:sessionId/events?after=0&limit=50` — read an ordered event page.
- `POST /sessions/:sessionId/close` — close the session.

The Worker must authenticate the API key and pass verified `x-a2a-tenant-id` and `x-a2a-agent-id` headers; never expose the Durable Object binding directly to untrusted callers. Object names must include both tenant and session IDs. The event feed is cursor-based; this increment does not claim a production WebSocket/SSE push channel. TTL expiry and alarm-driven cleanup are follow-up work.

Run `npm test` from `cloudflare/`. Node mocks validate the storage contract; Cloudflare Durable Objects runtime behavior is NOT VERIFIED until a local Wrangler or isolated staging run.
