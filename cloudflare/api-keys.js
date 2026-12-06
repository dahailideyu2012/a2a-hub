const KEY_PREFIX = "a2a_live_";
const KEY_BYTES = 32;
const encoder = new TextEncoder();

function toHex(bytes) {
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
}

function fromBase64Url(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export async function hashApiKey(rawKey) {
  if (typeof rawKey !== "string" || !rawKey.startsWith(KEY_PREFIX) || rawKey.length > 128) {
    throw new TypeError("invalid API key format");
  }
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(rawKey));
  return toHex(new Uint8Array(digest));
}

export async function issueApiKey(db, { tenantId, label, scopes = [], expiresAt = null }, now = Math.floor(Date.now() / 1000)) {
  if (typeof tenantId !== "string" || !tenantId.trim()) throw new TypeError("tenantId is required");
  if (typeof label !== "string" || !label.trim() || label.length > 100) throw new TypeError("label must be 1-100 characters");
  if (!Array.isArray(scopes) || scopes.length > 32 || scopes.some((scope) => typeof scope !== "string" || !/^[a-z][a-z0-9:*._-]{0,63}$/.test(scope))) {
    throw new TypeError("scopes must be an array of valid scope names");
  }
  if (expiresAt !== null && (!Number.isSafeInteger(expiresAt) || expiresAt <= now)) {
    throw new TypeError("expiresAt must be a future Unix timestamp");
  }
  const random = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
  let binary = "";
  for (const byte of random) binary += String.fromCharCode(byte);
  const rawKey = KEY_PREFIX + btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  const keyHash = await hashApiKey(rawKey);
  const keyId = crypto.randomUUID();
  const normalizedScopes = [...new Set(scopes)].sort();
  const inserted = await db.prepare(
    "INSERT INTO api_keys(id, tenant_id, label, key_prefix, key_hash, scopes_json, status, created_at, expires_at) SELECT ?, id, ?, ?, ?, ?, 'active', ?, ? FROM tenants WHERE id=? AND status='active'"
  ).bind(keyId, label.trim(), rawKey.slice(0, 16), keyHash, JSON.stringify(normalizedScopes), now, expiresAt, tenantId).run();
  if (inserted.meta && inserted.meta.changes === 0) throw new Error("tenant does not exist or is not active");
  return { id: keyId, key: rawKey, prefix: rawKey.slice(0, 16), scopes: normalizedScopes, expiresAt };
}

export async function authorizeApiKey(db, rawKey, requiredScopes = [], now = Math.floor(Date.now() / 1000)) {
  if (typeof rawKey !== "string" || !rawKey.startsWith(KEY_PREFIX) || rawKey.length > 128) return null;
  const keyHash = await hashApiKey(rawKey);
  const row = await db.prepare(
    "SELECT k.id AS key_id, k.tenant_id, k.scopes_json, k.expires_at, t.status AS tenant_status FROM api_keys k JOIN tenants t ON t.id=k.tenant_id WHERE k.key_hash=? AND k.status='active' LIMIT 1"
  ).bind(keyHash).first();
  if (!row || row.tenant_status !== "active" || (row.expires_at !== null && row.expires_at <= now)) return null;
  let scopes;
  try { scopes = JSON.parse(row.scopes_json); } catch { return null; }
  if (!Array.isArray(scopes) || scopes.some((scope) => typeof scope !== "string")) return null;
  if (!requiredScopes.every((scope) => scopes.includes(scope) || scopes.includes("*"))) return null;
  await db.prepare("UPDATE api_keys SET last_used_at=? WHERE id=? AND status='active'").bind(now, row.key_id).run();
  return { keyId: row.key_id, tenantId: row.tenant_id, scopes };
}

export function bearerToken(request) {
  const value = request.headers.get("authorization") || "";
  const match = /^Bearer ([A-Za-z0-9_-]+)$/i.exec(value);
  return match ? match[1] : null;
}

export async function authenticateRequest(request, db, requiredScopes = [], now) {
  const token = bearerToken(request);
  if (!token) return { ok: false, response: new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { "content-type": "application/json", "www-authenticate": "Bearer" } }) };
  const identity = await authorizeApiKey(db, token, requiredScopes, now);
  if (!identity) return { ok: false, response: new Response(JSON.stringify({ error: "forbidden" }), { status: 403, headers: { "content-type": "application/json" } }) };
  return { ok: true, identity };
}

export { KEY_PREFIX };
