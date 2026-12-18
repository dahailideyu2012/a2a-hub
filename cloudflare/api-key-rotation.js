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

export async function rotateApiKey(db, { tenantId, keyId, actorKeyId = null, scopes, gracePeriodSeconds = 0 }, now = Math.floor(Date.now() / 1000)) {
  if (typeof tenantId !== "string" || !tenantId.trim()) throw new TypeError("tenantId is required");
  if (typeof keyId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(keyId)) throw new TypeError("keyId is invalid");
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("timestamp is invalid");
  if (!Number.isSafeInteger(gracePeriodSeconds) || gracePeriodSeconds < 0 || gracePeriodSeconds > 3600) throw new TypeError("gracePeriodSeconds must be an integer from 0 to 3600");
  if (gracePeriodSeconds > 0 && scopes !== undefined) throw new TypeError("scope changes require immediate rotation");
  let scopesJson = null;
  if (scopes !== undefined) {
    if (!Array.isArray(scopes) || scopes.length > 32 ||
        scopes.some((scope) => typeof scope !== "string" || !/^[a-z][a-z0-9:*._-]{0,63}$/.test(scope))) {
      throw new TypeError("scopes must be an array of valid scope names");
    }
    scopesJson = JSON.stringify([...new Set(scopes)].sort());
  }
  const rawKey = makeSecret();
  const keyHash = await hashApiKey(rawKey);
  const nextId = crypto.randomUUID();
  const auditId = crypto.randomUUID();
  const insert = db.prepare(
    "INSERT INTO api_keys(id,tenant_id,label,key_prefix,key_hash,scopes_json,status,created_at,expires_at) SELECT ?,old.tenant_id,old.label,?,?,COALESCE(?,old.scopes_json),'active',?,old.expires_at FROM api_keys old JOIN tenants t ON t.id=old.tenant_id WHERE old.tenant_id=? AND old.id=? AND old.status='active' AND t.status='active' AND (old.expires_at IS NULL OR old.expires_at>?)"
  ).bind(nextId, rawKey.slice(0, 16), keyHash, scopesJson, now, tenantId, keyId, now);
  const revoke = gracePeriodSeconds === 0
    ? db.prepare(
        "UPDATE api_keys SET status='revoked' WHERE tenant_id=? AND id=? AND status='active' AND EXISTS (SELECT 1 FROM api_keys WHERE tenant_id=? AND id=? AND status='active')"
      ).bind(tenantId, keyId, tenantId, nextId)
    : db.prepare(
        "UPDATE api_keys SET expires_at=CASE WHEN expires_at IS NULL OR expires_at>? THEN ? ELSE expires_at END WHERE tenant_id=? AND id=? AND status='active' AND (expires_at IS NULL OR expires_at>?) AND EXISTS (SELECT 1 FROM api_keys WHERE tenant_id=? AND id=? AND status='active')"
      ).bind(now + gracePeriodSeconds, now + gracePeriodSeconds, tenantId, keyId, now, tenantId, nextId);
  const audit = db.prepare(
    "INSERT INTO audit_events(id,tenant_id,actor_key_id,action,resource_type,resource_id,outcome,metadata_json,occurred_at) SELECT ?,tenant_id,?,'api_key.rotated','api_key',?,'success',?,? FROM api_keys WHERE tenant_id=? AND id=? AND status='active'"
  ).bind(auditId, actorKeyId, keyId, JSON.stringify({ replacementKeyId: nextId, gracePeriodSeconds, ...(scopesJson === null ? {} : { scopes: JSON.parse(scopesJson) }) }), now, tenantId, nextId);
  const results = await db.batch([insert, revoke, audit]);
  if (Number(results?.[0]?.meta?.changes || 0) !== 1 || Number(results?.[1]?.meta?.changes || 0) !== 1 || Number(results?.[2]?.meta?.changes || 0) !== 1) {
    const error = new Error("api_key_not_rotatable");
    error.code = "api_key_not_rotatable";
    throw error;
  }
  return { id: nextId, key: rawKey, prefix: rawKey.slice(0, 16), rotatedAt: now, previousKeyRevoked: gracePeriodSeconds === 0, ...(gracePeriodSeconds > 0 ? { previousKeyGracePeriodSeconds: gracePeriodSeconds } : {}) };
}

export async function handleApiKeyRotationRequest(request, db, identity, keyId) {
  if (!identity?.tenantId) return json({ error: "unauthorized" }, 401);
  if (request.method !== "POST") return json({ error: "not_found" }, 404);
  if (!(identity.scopes || []).some((scope) => scope === "*" || scope === "keys:write")) return json({ error: "insufficient_scope" }, 403);
  try {
    const rawBody = await request.text();
    if (rawBody.length > 2048) return json({ error: "request_too_large" }, 413);
    let body = {};
    if (rawBody) {
      body = JSON.parse(rawBody);
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          Object.keys(body).some((key) => key !== "scopes" && key !== "gracePeriodSeconds")) throw new TypeError("only scopes is supported");
    }
    const gracePeriodSeconds = body.gracePeriodSeconds ?? 0;
    if (!Number.isSafeInteger(gracePeriodSeconds) || gracePeriodSeconds < 0 || gracePeriodSeconds > 3600) throw new TypeError("gracePeriodSeconds must be an integer from 0 to 3600");
    if (gracePeriodSeconds > 0 && !(identity.scopes || []).some((scope) => scope === "*" || scope === "keys:admin")) return json({ error: "insufficient_scope" }, 403);
    if (gracePeriodSeconds > 0 && body.scopes !== undefined) throw new TypeError("scope changes require immediate rotation");
    const actorScopes = identity.scopes || [];
    const mayDelegate = actorScopes.includes("*") || actorScopes.includes("keys:admin");
    if (body.scopes !== undefined) {
      if (!Array.isArray(body.scopes)) throw new TypeError("scopes must be an array");
      if (!mayDelegate && body.scopes.some((scope) => scope === "*" || !actorScopes.includes(scope))) {
        return json({ error: "scope_escalation_denied" }, 403);
      }
    }
    let effectiveScopes = body.scopes;
    if (effectiveScopes === undefined && !mayDelegate) {
      // Match the MCP path: delegated callers may not inherit a target key's wider privileges.
      // Resolve only an active, unexpired key inside the authenticated tenant before rotating.
      const now = Math.floor(Date.now() / 1000);
      const target = await db.prepare(
        "SELECT old.scopes_json FROM api_keys old JOIN tenants t ON t.id=old.tenant_id WHERE old.tenant_id=? AND old.id=? AND old.status='active' AND t.status='active' AND (old.expires_at IS NULL OR old.expires_at>?) LIMIT 1"
      ).bind(identity.tenantId, keyId, now).first();
      if (!target) return json({ error: "api_key_not_found_or_expired" }, 404);
      let targetScopes;
      try { targetScopes = JSON.parse(target.scopes_json || "[]"); } catch { throw new Error("api_key_scope_state_invalid"); }
      if (!Array.isArray(targetScopes) || targetScopes.some((scope) => typeof scope !== "string")) {
        throw new Error("api_key_scope_state_invalid");
      }
      // A target wildcard means all scopes; intersect it with the caller's explicit scopes.
      effectiveScopes = targetScopes.includes("*")
        ? actorScopes.filter((scope) => scope !== "*")
        : targetScopes.filter((scope) => actorScopes.includes(scope));
    }
    const result = await rotateApiKey(db, { tenantId: identity.tenantId, keyId, actorKeyId: identity.keyId ?? null, scopes: effectiveScopes, gracePeriodSeconds });
    return json({ key: result }, 201);
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return json({ error: "invalid_request", detail: error.message }, 400);
    if (error.code === "api_key_not_rotatable") return json({ error: "api_key_not_found_or_expired" }, 404);
    return json({ error: "api_key_rotation_unavailable" }, 503);
  }
}
