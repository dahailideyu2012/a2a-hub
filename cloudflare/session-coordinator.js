const MAX_EVENTS = 100;
const MAX_EVENT_BYTES = 16 * 1024;
const SESSION_TTL_SECONDS = 24 * 60 * 60;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}
function validId(value) { return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value); }
function eventKey(tenantId, sessionId, sequence) { return "event:" + tenantId + ":" + sessionId + ":" + String(sequence).padStart(12, "0"); }

export class AgentSessionCoordinator {
  constructor(state, env) { this.state = state; this.env = env; }

  async fetch(request) {
    const url = new URL(request.url);
    const tenantId = request.headers.get("x-a2a-tenant-id");
    const agentId = request.headers.get("x-a2a-agent-id");
    if (!validId(tenantId) || !validId(agentId)) return json({ error: "unauthorized" }, 401);
    if (this.state.id?.name !== "session:" + tenantId + ":" + (new URL(request.url).pathname.match(/^\\/sessions\\/([^/]+)/)?.[1] || "")) {
      return json({ error: "session_identity_mismatch" }, 403);
    }
    const match = /^\/sessions\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})(?:\/(heartbeat|events|close))?$/.exec(url.pathname);
    if (!match) return json({ error: "not_found" }, 404);
    const sessionId = match[1];
    const action = match[2] || "session";
    const key = "session:" + tenantId + ":" + sessionId;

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
        return json({ session }, 201);
      }
      const session = await this.state.storage.get(key);
      if (!session || session.agentId !== agentId) return json({ error: "session_not_found" }, 404);
      if (session.expiresAt && session.expiresAt <= Math.floor(Date.now() / 1000)) return json({ error: "session_expired" }, 410);
      if (action === "heartbeat" && request.method === "POST") {
        const now = Math.floor(Date.now() / 1000);
        const updated = { ...session, status: "online", heartbeatAt: now, expiresAt: now + SESSION_TTL_SECONDS };
        await this.state.storage.put(key, updated);
        return json({ status: "online", heartbeatAt: now });
      }
      if (action === "events" && request.method === "POST") {
        const body = await request.json();
        if (!validId(body.eventId) || !validId(body.type)) return json({ error: "invalid_event" }, 400);
        const encoded = JSON.stringify(body.payload ?? {});
        if (new TextEncoder().encode(encoded).byteLength > MAX_EVENT_BYTES) return json({ error: "event_too_large" }, 413);
        const dedupeKey = "dedupe:" + tenantId + ":" + sessionId + ":" + body.eventId;
        const result = await this.state.storage.transaction(async (txn) => {
          const current = await txn.get(key);
          if (!current || current.agentId !== agentId) return { kind: "missing" };
          if (current.status !== "online") return { kind: "closed" };
          const duplicate = await txn.get(dedupeKey);
          if (duplicate) return { kind: "replay", event: duplicate };
          const sequence = current.sequence + 1;
          const event = { eventId: body.eventId, type: body.type, payload: JSON.parse(encoded), sequence, createdAt: Math.floor(Date.now() / 1000) };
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
        return json({ event: result.event, replayed: false }, 201);
      }
      if (action === "events" && request.method === "GET") {
        const after = Number(url.searchParams.get("after") || 0);
        const limit = Number(url.searchParams.get("limit") || 50);
        if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_EVENTS) return json({ error: "invalid_cursor" }, 400);
        const stored = await this.state.storage.list({ prefix: "event:" + tenantId + ":" + sessionId + ":", startAfter: eventKey(tenantId, sessionId, after), limit });
        const events = [...stored.values()];
        return json({ events, nextCursor: events.length ? events[events.length - 1].sequence : after, hasMore: events.length === limit });
      }
      if (action === "close" && request.method === "POST") {
        await this.state.storage.put(key, { ...session, status: "closed", closedAt: Math.floor(Date.now() / 1000) });
        return json({ status: "closed" });
      }
      return json({ error: "method_not_allowed" }, 405);
    } catch {
      return json({ error: "session_storage_unavailable" }, 503);
    }
  }
}
