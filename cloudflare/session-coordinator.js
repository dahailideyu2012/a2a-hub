const MAX_EVENTS = 100;
const MAX_EVENT_BYTES = 16 * 1024;
const SESSION_TTL_SECONDS = 24 * 60 * 60;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}
function validId(value) { return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value); }
function encoded(value) { return encodeURIComponent(value); }
function sessionObjectName(tenantId, sessionId) { return "session:" + encoded(tenantId) + ":" + encoded(sessionId); }
function sessionKey(tenantId, sessionId) { return sessionObjectName(tenantId, sessionId); }
function eventPrefix(tenantId, sessionId) { return "event:" + encoded(tenantId) + ":" + encoded(sessionId) + ":"; }
function dedupePrefix(tenantId, sessionId) { return "dedupe:" + encoded(tenantId) + ":" + encoded(sessionId) + ":"; }
function eventKey(tenantId, sessionId, sequence) { return eventPrefix(tenantId, sessionId) + String(sequence).padStart(12, "0"); }

export class AgentSessionCoordinator {
  constructor(state, env) { this.state = state; this.env = env; }

  async webSocketMessage(socket, message) {
    try {
      const attachment = socket.deserializeAttachment?.();
      if (!attachment || !validId(attachment.tenantId) || !validId(attachment.sessionId) || !validId(attachment.agentId)) {
        socket.close(1008, "invalid session attachment");
        return;
      }
      const session = await this.state.storage.get(sessionKey(attachment.tenantId, attachment.sessionId));
      if (!session || session.agentId !== attachment.agentId || session.status !== "online") {
        socket.close(1008, "session is not active");
        return;
      }
      const payload = typeof message === "string" ? JSON.parse(message) : null;
      if (payload?.type === "ping") socket.send(JSON.stringify({ type: "pong", at: Math.floor(Date.now() / 1000) }));
      else socket.send(JSON.stringify({ type: "error", code: "unsupported_frame" }));
    } catch {
      try { socket.send(JSON.stringify({ type: "error", code: "invalid_frame" })); } catch {}
    }
  }

  webSocketClose(socket) {
    try { socket.close(1000, "closed"); } catch {}
  }

  async alarm() {
    const prefix = "session:";
    const entries = await this.state.storage.list({ prefix });
    const current = [...entries.values()].find((value) => value && value.tenantId && value.sessionId);
    if (!current) return;
    const now = Math.floor(Date.now() / 1000);
    if (current.expiresAt > now) {
      await this.state.storage.setAlarm(current.expiresAt * 1000);
      return;
    }
    const tag = sessionObjectName(current.tenantId, current.sessionId);
    for (const socket of this.state.getWebSockets?.(tag) || []) {
      try { socket.close(1001, "session expired"); } catch {}
    }
    await this.state.storage.deleteAll();
  }

  async fetch(request) {
    const url = new URL(request.url);
    const tenantId = request.headers.get("x-a2a-tenant-id");
    const agentId = request.headers.get("x-a2a-agent-id");
    if (!validId(tenantId) || !validId(agentId)) return json({ error: "unauthorized" }, 401);
    const match = /^\/sessions\/([^/]+)(?:\/(heartbeat|events|close|stream))?$/.exec(url.pathname);
    if (!match) return json({ error: "not_found" }, 404);
    let sessionId;
    try { sessionId = decodeURIComponent(match[1]); } catch { return json({ error: "invalid_session_id" }, 400); }
    if (!validId(sessionId)) return json({ error: "invalid_session_id" }, 400);
    if (this.state.id?.name !== sessionObjectName(tenantId, sessionId)) return json({ error: "session_identity_mismatch" }, 403);
    const action = match[2] || "session";
    const key = sessionKey(tenantId, sessionId);

    try {
      if (action === "session" && request.method === "POST") {
        const body = await request.json();
        if (body.agentId !== agentId) return json({ error: "agent_mismatch" }, 403);
        const now = Math.floor(Date.now() / 1000);
        const session = { tenantId, sessionId, agentId, status: "online", sequence: 0, createdAt: now, heartbeatAt: now, expiresAt: now + SESSION_TTL_SECONDS };
        const created = await this.state.storage.transaction(async (txn) => {
          const existing = await txn.get(key);
          if (existing) return false;
          await txn.put(key, session);
          return true;
        });
        if (!created) return json({ error: "session_already_exists" }, 409);
        await this.state.storage.setAlarm?.(session.expiresAt * 1000);
        return json({ session }, 201);
      }
      const session = await this.state.storage.get(key);
      if (!session || session.agentId !== agentId) return json({ error: "session_not_found" }, 404);
      if (session.expiresAt !== undefined && session.expiresAt !== null && session.expiresAt <= Math.floor(Date.now() / 1000)) return json({ error: "session_expired" }, 410);
      if (action === "session" && request.method === "GET") {
        return json({ session: {
          sessionId: session.sessionId, agentId: session.agentId, status: session.status,
          sequence: session.sequence, createdAt: session.createdAt, heartbeatAt: session.heartbeatAt,
          expiresAt: session.expiresAt, closedAt: session.closedAt ?? null,
        } });
      }
      if (action === "stream" && request.method === "GET") {
        if (session.status !== "online") return json({ error: "session_closed" }, 409);
        if ((request.headers.get("upgrade") || "").toLowerCase() !== "websocket") return json({ error: "websocket_upgrade_required" }, 426);
        const Pair = this.env.WebSocketPair || globalThis.WebSocketPair;
        if (typeof Pair !== "function" || typeof this.state.acceptWebSocket !== "function") return json({ error: "websocket_unavailable" }, 501);
        const pair = new Pair();
        const client = pair[0];
        const server = pair[1];
        const tag = sessionObjectName(tenantId, sessionId);
        server.serializeAttachment?.({ tenantId, sessionId, agentId });
        this.state.acceptWebSocket(server, [tag]);
        server.send(JSON.stringify({ type: "session.ready", sessionId, sequence: session.sequence }));
        if (typeof this.env.createWebSocketResponse === "function") return this.env.createWebSocketResponse(client);
        return new Response(null, { status: 101, webSocket: client });
      }
      if (action === "heartbeat" && request.method === "POST") {
        if (session.status !== "online") return json({ error: "session_closed" }, 409);
        const now = Math.floor(Date.now() / 1000);
        const updated = { ...session, status: "online", heartbeatAt: now, expiresAt: now + SESSION_TTL_SECONDS };
        await this.state.storage.put(key, updated);
        await this.state.storage.setAlarm?.(updated.expiresAt * 1000);
        return json({ status: "online", heartbeatAt: now });
      }
      if (action === "events" && request.method === "POST") {
        const body = await request.json();
        if (!validId(body.eventId) || !validId(body.type)) return json({ error: "invalid_event" }, 400);
        const encodedPayload = JSON.stringify(body.payload ?? {});
        if (new TextEncoder().encode(encodedPayload).byteLength > MAX_EVENT_BYTES) return json({ error: "event_too_large" }, 413);
        const dedupeKey = dedupePrefix(tenantId, sessionId) + encoded(body.eventId);
        const result = await this.state.storage.transaction(async (txn) => {
          const current = await txn.get(key);
          if (!current || current.agentId !== agentId) return { kind: "missing" };
          if (current.status !== "online") return { kind: "closed" };
          const duplicate = await txn.get(dedupeKey);
          if (duplicate) return { kind: "replay", event: duplicate };
          const sequence = current.sequence + 1;
          const event = { eventId: body.eventId, type: body.type, payload: JSON.parse(encodedPayload), sequence, createdAt: Math.floor(Date.now() / 1000) };
          await txn.put({
            [key]: { ...current, sequence },
            [eventKey(tenantId, sessionId, sequence)]: event,
            [dedupeKey]: event,
          });
          return { kind: "created", event };
        });
        if (result.kind === "missing") return json({ error: "session_not_found" }, 404);
        if (result.kind === "closed") return json({ error: "session_closed" }, 409);
        if (result.kind === "replay") return json({ event: result.event, replayed: true });
        const tag = sessionObjectName(tenantId, sessionId);
        for (const socket of this.state.getWebSockets?.(tag) || []) {
          try { socket.send(JSON.stringify({ type: "session.event", event: result.event })); } catch { /* disconnected sockets are removed by the runtime */ }
        }
        return json({ event: result.event, replayed: false }, 201);
      }
      if (action === "events" && request.method === "GET") {
        const after = Number(url.searchParams.get("after") || 0);
        const limit = Number(url.searchParams.get("limit") || 50);
        if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_EVENTS) return json({ error: "invalid_cursor" }, 400);
        const stored = await this.state.storage.list({ prefix: eventPrefix(tenantId, sessionId), startAfter: eventKey(tenantId, sessionId, after), limit });
        const events = [...stored.values()];
        return json({ events, nextCursor: events.length ? events[events.length - 1].sequence : after, hasMore: events.length === limit });
      }
      if (action === "close" && request.method === "POST") {
        const closedAt = Math.floor(Date.now() / 1000);
        const closed = { ...session, status: "closed", closedAt, expiresAt: closedAt + 3600 };
        await this.state.storage.put(key, closed);
        await this.state.storage.setAlarm?.(closed.expiresAt * 1000);
        return json({ status: "closed" });
      }
      return json({ error: "method_not_allowed" }, 405);
    } catch {
      return json({ error: "session_storage_unavailable" }, 503);
    }
  }
}
