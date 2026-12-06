# Realtime Agent Session Streams

The Durable Object session coordinator exposes an authenticated WebSocket stream for a tenant-owned Agent session.

## Connect and exchange events

- The authenticated Worker must resolve the namespace ID with `idFromName("session:" + tenantId + ":" + sessionId)` and call the stub through its service binding; the DO checks `state.id.name` against the tenant/session path.
- Open `POST /sessions/:sessionId` with verified tenant and Agent headers to create a session; reusing an existing session ID returns 409 and cannot reset its event sequence.
- Connect with `GET /sessions/:sessionId/stream` and `Upgrade: websocket`.
- The server sends `session.ready` with the current sequence.
- A client may send `{"type":"ping"}`; the server responds with `{"type":"pong"}`.
- When a session event is committed through `POST /sessions/:sessionId/events`, connected sockets tagged to that tenant/session receive `session.event`.
- The existing cursor event feed remains available for reconnect/replay.

The Durable Object validates the session owner again for every incoming WebSocket frame. Socket tags are tenant-qualified. Delivery to connected sockets is best-effort; clients must use the persisted cursor feed to recover missed events. This is not a durable exactly-once push guarantee.

## Runtime requirements and limitations

The namespace must be invoked only through an authenticated Worker service binding; do not expose the Durable Object directly. The deployment must use a Cloudflare Durable Objects runtime that supports WebSocketPair, acceptWebSocket, socket tags and serialized attachments. Node mocks only test the application contract; a Wrangler local/remote integration run is required to verify the real runtime and concurrent socket behavior.

Run `cd cloudflare && npm test`.
