import { hashApiKey } from "./api-keys.js";

const PREFIX = "a2a_live_";
function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store", "x-content-type-options": "nosniff",
  }});
}
function makeSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return PREFIX + btoa(binary).split("+").join("-").split("/").join("_").replace(/=+$/g, "");
}

export async function rotateApiKey(db, { tenantId, keyId, actorKeyId = null, graceSeconds = 0 }, now = Math.floor(Date.now() / 1000)) {
  if (typeof tenantId !== "string" || !tenantId.trim()) throw new TypeError("tenantId is required");
  if (typeof keyId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(keyId)) throw new TypeError("keyId is invalid");
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("timestamp is invalid");
  if (!Number.isSafeInteger(graceSeconds) || graceSeconds < 0 || graceSeconds > 7 * 86400) {
    throw new RangeError("graceSeconds must be between 0 and 604800");
  }
  const rawKey = makeSecret();
  const keyHash = await hashApiKey(rawKey);
  const nextId = crypto.randomUUID();
  const auditId = crypto.randomUUID();
  const insert = db.prepare(
    "INSERT INTO api_keys(id,tenant_id,label,key_prefix,key_hash,scopes_json,status,created_at,expires_at) SELECT ?,old.tenant_id,old.label,?,?,old.scopes_json,'active',?,old.expires_at FROM api_keys old JOIN tenants t ON t.id=old.tenant_id WHERE old.tenant_id=? AND old.id=? AND old.status='active' AND t.status='active' AND (old.expires_at IS NULL OR old.expires_at>?)"
  ).bind(nextId, rawKey.slice(0, 16), keyHash, now, tenantId, keyId, now);
  const revoke = graceSeconds === 0
    ? db.prepare(
      "UPDATE api_keys SET status='revoked' WHERE tenant_id=? AND id=? AND status='active' AND EXISTS (SELECT 1 FROM api_keys WHERE tenant_id=? AND id=? AND status='active')"
    ).bind(tenantId, keyId, tenantId, nextId)
    : db.prepare(
      "UPDATE api_keys SET expires_at=CASE WHEN expires_at IS NULL OR expires_at>? THEN ? ELSE expires_at END WHERE tenant_id=? AND id=? AND status='active' AND EXISTS (SELECT 1 FROM api_keys WHERE tenant_id=? AND id=? AND status='active')"
    ).bind(now + graceSeconds, now + graceSeconds, tenantId, keyId, tenantId, nextId);
  const audit = db.prepare(
    "INSERT INTO audit_events(id,tenant_id,actor_key_id,action,resource_type,resource_id,outcome,metadata_json,occurred_at) SELECT ?,tenant_id,?,'api_key.rotated','api_key',?,'success',?,? FROM api_keys WHERE tenant_id=? AND id=? AND status='active'"
  ).bind(auditId, actorKeyId, keyId, JSON.stringify({ replacementKeyId: nextId, graceSeconds }), now, tenantId, nextId);
  const results = await db.batch([insert, revoke, audit]);
  if (Number(results?.[0]?.meta?.changes || 0) !== 1 || Number(results?.[1]?.meta?.changes || 0) !== 1 || Number(results?.[2]?.meta?.changes || 0) !== 1) {
    const error = new Error("api_key_not_rotatable");
    error.code = "api_key_not_rotatable";
    throw error;
  }
  return { id: nextId, key: rawKey, prefix: rawKey.slice(0, 16), rotatedAt: now,
    previousKeyRevoked: graceSeconds === 0, previousKeyGraceSeconds: graceSeconds };
}

export async function handleApiKeyRotationRequest(request, db, identity, keyId) {
  if (!identity?.tenantId) return json({ error: "unauthorized" }, 401);
  if (request.method !== "POST") return json({ error: "not_found" }, 404);
  if (!(identity.scopes || []).some((scope) => scope === "*" || scope === "keys:write")) return json({ error: "insufficient_scope" }, 403);
  try {
    let body = {};
    const rawBody = await request.text();
    if (rawBody.length > 4096) return json({ error: "request_too_large" }, 413);
    if (rawBody) {
      body = JSON.parse(rawBody);
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          Object.keys(body).some((key) => key !== "graceSeconds")) {
        return json({ error: "invalid_request", detail: "only graceSeconds is supported" }, 400);
      }
    }
    const result = await rotateApiKey(db, {
      tenantId: identity.tenantId, keyId, actorKeyId: identity.keyId ?? null,
      graceSeconds: body.graceSeconds === undefined ? 0 : body.graceSeconds,
    });
    return json({ key: result }, 201);
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError || error instanceof RangeError) return json({ error: "invalid_request", detail: error.message }, 400);
    if (error.code === "api_key_not_rotatable") return json({ error: "api_key_not_found_or_expired" }, 404);
    return json({ error: "api_key_rotation_unavailable" }, 503);
  }
}
