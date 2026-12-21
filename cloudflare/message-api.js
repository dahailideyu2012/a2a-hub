import { prepareUsageReservation } from "./usage-metering.js";
const MAX_PAYLOAD_BYTES = 64 * 1024;
const MAX_PAGE_SIZE = 100;
const MESSAGE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
  }});
}
function required(value, name, max = 128) {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new TypeError(name + " is invalid");
  return value.trim();
}
function decodeMessageId(encoded) {
  let id;
  try { id = decodeURIComponent(encoded); } catch { throw new TypeError("messageId is invalid"); }
  if (!MESSAGE_ID.test(id)) throw new TypeError("messageId is invalid");
  return id;
}

function decodeCursor(value) {
  if (!value) return null;
  if (typeof value !== "string" || value.length > 256) throw new TypeError("cursor is invalid");
  let parsed;
  try { parsed = JSON.parse(atob(value.replace(/-/g, "+").replace(/_/g, "/"))); } catch { throw new TypeError("cursor is invalid"); }
  if (!Number.isSafeInteger(parsed.createdAt) || parsed.createdAt < 0 || typeof parsed.id !== "string" || !MESSAGE_ID.test(parsed.id)) throw new TypeError("cursor is invalid");
  return parsed;
}
function encodeCursor(row) {
  const raw = btoa(JSON.stringify({ createdAt: row.created_at, id: row.id }));
  return raw.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function present(row) {
  let payload = {};
  try { payload = JSON.parse(row.payload_json); } catch { payload = {}; }
  return { id: row.id, tenantId: row.tenant_id, conversationId: row.conversation_id,
    senderAgentId: row.sender_agent_id, recipientAgentId: row.recipient_agent_id,
    status: row.status, payload, createdAt: row.created_at, updatedAt: row.updated_at };
}
const SELECT_MESSAGE = "SELECT id,tenant_id,conversation_id,sender_agent_id,recipient_agent_id,payload_json,status,created_at,updated_at FROM messages";

export async function createMessage(db, identity, input, now = Math.floor(Date.now() / 1000)) {
  const tenantId = required(identity?.tenantId, "tenantId");
  if (!(identity.scopes || []).includes("*") && !(identity.scopes || []).includes("messages:send")) throw new Error("insufficient_scope");
  const conversationId = required(input?.conversationId, "conversationId");
  const senderAgentId = required(input?.senderAgentId, "senderAgentId");
  const recipientAgentId = input?.recipientAgentId == null ? null : required(input.recipientAgentId, "recipientAgentId");
  const idempotencyKey = required(input?.idempotencyKey, "idempotencyKey");
  const payload = input?.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new TypeError("payload must be an object");
  const payloadJson = JSON.stringify(payload);
  if (new TextEncoder().encode(payloadJson).byteLength > MAX_PAYLOAD_BYTES) throw new RangeError("payload exceeds 64 KiB");
  const sender = await db.prepare("SELECT id FROM agents WHERE tenant_id=? AND id=? AND status='active' LIMIT 1").bind(tenantId, senderAgentId).first();
  if (!sender) throw new TypeError("sender agent is not active in this tenant");
  if (recipientAgentId) {
    const recipient = await db.prepare("SELECT id FROM agents WHERE tenant_id=? AND id=? AND status='active' LIMIT 1").bind(tenantId, recipientAgentId).first();
    if (!recipient) throw new TypeError("recipient agent is not active in this tenant");
  }
  const messageId = crypto.randomUUID();
  const outboxId = crypto.randomUUID();
  const usageRequestId = "message:" + idempotencyKey;
  const usage = await prepareUsageReservation(db, {
    tenantId, apiKeyId: identity.keyId ?? null, agentId: senderAgentId,
    eventType: "message.accepted", units: 1, requestId: usageRequestId,
  }, now);
  const deliveryPayload = JSON.stringify({ messageId, tenantId, conversationId, senderAgentId, recipientAgentId, payload });
  await db.batch([
    usage.statement,
    db.prepare("INSERT OR IGNORE INTO messages(id,tenant_id,conversation_id,sender_agent_id,recipient_agent_id,idempotency_key,payload_json,status,created_at,updated_at) SELECT ?,?,?,?,?,?,?,'queued',?,? WHERE EXISTS (SELECT 1 FROM usage_events WHERE tenant_id=? AND request_id=? AND event_type=? AND units=? AND api_key_id IS ? AND agent_id IS ?)")
      .bind(messageId, tenantId, conversationId, senderAgentId, recipientAgentId, idempotencyKey, payloadJson, now, now,
        tenantId, usageRequestId, usage.eventType, usage.units, usage.apiKeyId, usage.agentId),
    db.prepare("INSERT INTO delivery_outbox(id,tenant_id,message_id,payload_json,status,attempts,next_attempt_at,created_at,updated_at) SELECT ?,tenant_id,id,?,'pending',0,?,?,? FROM messages WHERE tenant_id=? AND idempotency_key=? ON CONFLICT(tenant_id,message_id) DO NOTHING")
      .bind(outboxId, deliveryPayload, now, now, now, tenantId, idempotencyKey),
  ]);
  const row = await db.prepare(SELECT_MESSAGE + " WHERE tenant_id=? AND idempotency_key=? LIMIT 1").bind(tenantId, idempotencyKey).first();
  if (!row) {
    const existingUsage = await db.prepare("SELECT id,units,event_type,api_key_id,agent_id FROM usage_events WHERE tenant_id=? AND request_id=? LIMIT 1")
      .bind(tenantId, usageRequestId).first();
    if (!existingUsage) {
      const error = new Error("monthly usage quota exceeded");
      error.code = "quota_exceeded";
      throw error;
    }
    const sameUsage = Number(existingUsage.units) === usage.units && existingUsage.event_type === usage.eventType &&
      (existingUsage.api_key_id ?? null) === usage.apiKeyId && (existingUsage.agent_id ?? null) === usage.agentId;
    if (!sameUsage) {
      const error = new Error("usage request id conflicts with another operation");
      error.code = "idempotency_conflict";
      throw error;
    }
    throw new Error("message persistence failed");
  }
  const replayed = row.id !== messageId;
  if (replayed && (row.payload_json !== payloadJson || row.conversation_id !== conversationId ||
      row.sender_agent_id !== senderAgentId || (row.recipient_agent_id ?? null) !== recipientAgentId)) {
    const error = new Error("idempotency key reused with a different message request");
    error.code = "idempotency_conflict";
    throw error;
  }
  return { message: present(row), replayed };
}

export async function getMessage(db, tenantId, messageId) {
  const row = await db.prepare(SELECT_MESSAGE + " WHERE tenant_id=? AND id=? LIMIT 1").bind(required(tenantId, "tenantId"), required(messageId, "messageId")).first();
  return row ? present(row) : null;
}

export async function listMessages(db, tenantId, { conversationId, limit = 50, cursor = null } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) throw new RangeError("limit must be between 1 and 100");
  if (conversationId !== undefined && conversationId !== null) required(conversationId, "conversationId");
  const after = decodeCursor(cursor);
  const clauses = ["tenant_id=?"];
  const args = [required(tenantId, "tenantId")];
  if (conversationId !== undefined && conversationId !== null) { clauses.push("conversation_id=?"); args.push(required(conversationId, "conversationId")); }
  if (after) { clauses.push("(created_at < ? OR (created_at = ? AND id < ?))"); args.push(after.createdAt, after.createdAt, after.id); }
  args.push(limit + 1);
  const result = await db.prepare(SELECT_MESSAGE + " WHERE " + clauses.join(" AND ") + " ORDER BY created_at DESC,id DESC LIMIT ?").bind(...args).all();
  const rows = result.results || [];
  const items = rows.slice(0, limit).map(present);
  return { items, nextCursor: rows.length > limit ? encodeCursor(rows[limit - 1]) : null };
}

export async function cancelMessage(db, tenantId, messageId, now = Math.floor(Date.now() / 1000)) {
  const result = await db.batch([
    db.prepare("UPDATE messages SET status='cancelled',updated_at=? WHERE tenant_id=? AND id=? AND status IN ('accepted','queued') AND EXISTS (SELECT 1 FROM delivery_outbox WHERE tenant_id=? AND message_id=? AND status='pending')").bind(now, tenantId, messageId, tenantId, messageId),
    db.prepare("UPDATE delivery_outbox SET status='dead',last_error_code='message_cancelled',updated_at=? WHERE tenant_id=? AND message_id=? AND status='pending'").bind(now, tenantId, messageId),
  ]);
  return Number(result?.[0]?.meta?.changes || 0) === 1;
}

export async function handleMessageRequest(request, db, identity) {
  if (!identity?.tenantId) return json({ error: "unauthorized" }, 401);
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, "");
  try {
    if (path === "/v1/messages" && request.method === "POST") {
      const result = await createMessage(db, identity, await request.json());
      return json(result, result.replayed ? 200 : 202);
    }
    if (path === "/v1/messages" && request.method === "GET") {
      if (!(identity.scopes || []).some((scope) => scope === "*" || scope === "messages:read")) return json({ error: "insufficient_scope" }, 403);
      const allowed = new Set(["conversationId", "limit", "cursor"]);
      const entries = [...url.searchParams.entries()];
      const keys = entries.map(([key]) => key);
      if (keys.some((key) => !allowed.has(key)) || new Set(keys).size !== keys.length || entries.some(([, value]) => value === "")) {
        return json({ error: "invalid_message_query" }, 400);
      }
      const rawLimit = url.searchParams.get("limit") ?? "50";
      if (!/^[0-9]+$/.test(rawLimit)) return json({ error: "invalid_limit" }, 400);
      return json(await listMessages(db, identity.tenantId, {
        conversationId: url.searchParams.get("conversationId") ?? undefined,
        limit: Number(rawLimit), cursor: url.searchParams.get("cursor"),
      }));
    }
    const match = /^\/v1\/messages\/([^/]+)(?:\/(cancel))?$/.exec(path);
    if (match && request.method === "GET" && !match[2]) {
      if (!(identity.scopes || []).some((s) => s === "*" || s === "messages:read")) return json({ error: "insufficient_scope" }, 403);
      const message = await getMessage(db, identity.tenantId, decodeMessageId(match[1]));
      return message ? json({ message }) : json({ error: "message_not_found" }, 404);
    }
    if (match && request.method === "POST" && match[2] === "cancel") {
      if (!(identity.scopes || []).some((s) => s === "*" || s === "messages:cancel")) return json({ error: "insufficient_scope" }, 403);
      const ok = await cancelMessage(db, identity.tenantId, decodeMessageId(match[1]));
      return ok ? json({ status: "cancelled" }) : json({ error: "message_not_cancellable" }, 409);
    }
    return json({ error: "not_found" }, 404);
  } catch (error) {
    if (error.code === "idempotency_conflict") return json({ error: "idempotency_conflict" }, 409);
    if (error.code === "quota_exceeded") return json({ error: "monthly_usage_quota_exceeded" }, 429);
    if (error.code === "tenant_inactive") return json({ error: "tenant_not_active" }, 403);
    if (error instanceof TypeError || error instanceof RangeError || error instanceof SyntaxError || error instanceof URIError) return json({ error: "invalid_request", detail: error.message }, 400);
    if (error.message === "insufficient_scope") return json({ error: "insufficient_scope" }, 403);
    return json({ error: "message_service_unavailable" }, 503);
  }
}
