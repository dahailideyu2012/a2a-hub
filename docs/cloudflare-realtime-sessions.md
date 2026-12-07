# Realtime Agent Session Streams

The Durable Object owns one tenant/session pair and exposes an authenticated WebSocket event stream.

## Routes

- `POST /sessions/:sessionId` — create a new session; duplicate IDs return 409 and cannot reset sequence.
- `POST /sessions/:sessionId/heartbeat` — renew the 24-hour presence lease.
- `POST /sessions/:sessionId/events` — append an idempotent event and best-effort push it to connected sockets.
- `GET /sessions/:sessionId/events?after=0&limit=50` — replay the durable event journal.
- `GET /sessions/:sessionId/stream` — WebSocket upgrade; sends `session.ready` and `session.event` frames.
- `POST /sessions/:sessionId/close` — close and retain briefly for cleanup.

The public Worker resolves the namespace ID using `idFromName("session:" + encodeURIComponent(tenantId) + ":" + encodeURIComponent(sessionId))`. It derives tenant identity from the authenticated API key, checks that the Agent is active in that tenant, and only then invokes the DO service binding. Client-supplied tenant headers are never trusted.

## Reliability and cleanup

WebSocket delivery is best-effort. The persisted cursor feed is the authoritative recovery mechanism. Session, event and dedupe keys use encoded key segments to prevent delimiter collisions. A Durable Object alarm closes connected sockets and deletes session/event/dedupe storage after expiry; a closed session receives a one-hour retention window before cleanup. Closed sessions cannot be revived by heartbeat or reopened as a WebSocket; clients must create a new session ID.

## Runtime boundary

Node tests validate the application contract. Real Cloudflare Durable Objects WebSocket upgrade, hibernation, alarm scheduling and D1 behavior remain unverified until an isolated Wrangler/staging run. No production resources are touched by this change.
