const KEY_PREFIX = "a2a_live_";
const SCOPE_CATALOG = Object.freeze([
  { scope: "agents:read", description: "Discover and read tenant Agents and their usage." },
  { scope: "agents:write", description: "Register, heartbeat and disable tenant Agents." },
  { scope: "audit:read", description: "Read tenant audit events and exports." },
  { scope: "billing:read", description: "Read tenant subscriptions, invoices and billing events." },
  { scope: "billing:write", description: "Request tenant subscription lifecycle changes." },
  { scope: "keys:admin", description: "Administer API keys, including bulk revocation and delegated scopes." },
  { scope: "keys:read", description: "List and inspect tenant API keys." },
  { scope: "keys:write", description: "Create, rotate and revoke tenant API keys within delegated scope." },
  { scope: "messages:cancel", description: "Cancel tenant messages." },
  { scope: "messages:read", description: "Read tenant messages and delivery state." },
  { scope: "messages:send", description: "Send tenant-scoped messages." },
  { scope: "sessions:read", description: "Read tenant Agent sessions." },
  { scope: "sessions:write", description: "Create and update tenant Agent sessions." },
  { scope: "tasks:cancel", description: "Cancel tenant A2A tasks." },
  { scope: "tasks:read", description: "Read and poll tenant A2A tasks." },
  { scope: "tasks:write", description: "Submit, retry and update tenant A2A tasks." },
  { scope: "usage:read", description: "Read tenant usage, quota and metering events." },
]);
const REVOCATION_REASONS = new Set(["compromised", "owner_request", "rotation", "policy_violation", "unspecified"]);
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

export async function issueApiKey(db, { tenantId, label, scopes = [], expiresAt = null, actorKeyId = null }, now = Math.floor(Date.now() / 1000)) {
  if (typeof tenantId !== "string" || !tenantId.trim()) throw new TypeError("tenantId is required");
  if (actorKeyId !== null && (typeof actorKeyId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(actorKeyId))) throw new TypeError("actorKeyId is invalid");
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
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("timestamp is invalid");
  const insert = db.prepare(
    "INSERT INTO api_keys(id, tenant_id, label, key_prefix, key_hash, scopes_json, status, created_at, expires_at) SELECT ?, id, ?, ?, ?, ?, 'active', ?, ? FROM tenants WHERE id=? AND status='active'"
  ).bind(keyId, label.trim(), rawKey.slice(0, 16), keyHash, JSON.stringify(normalizedScopes), now, expiresAt, tenantId);
  const audit = db.prepare(
    "INSERT INTO audit_events(id,tenant_id,actor_key_id,action,resource_type,resource_id,outcome,metadata_json,occurred_at) SELECT ?,tenant_id,?,'api_key.created','api_key',?,'success',?,? FROM api_keys WHERE tenant_id=? AND id=? AND status='active' AND changes()=1"
  ).bind(crypto.randomUUID(), actorKeyId, keyId, JSON.stringify({ label: label.trim(), scopes: normalizedScopes, expiresAt }), now, tenantId, keyId);
  const results = await db.batch([insert, audit]);
  if (Number(results?.[0]?.meta?.changes || 0) !== 1) throw new Error("tenant does not exist or is not active");
  if (Number(results?.[1]?.meta?.changes || 0) !== 1) throw new Error("api key audit write failed");
  return { id: keyId, key: rawKey, prefix: rawKey.slice(0, 16), scopes: normalizedScopes, expiresAt };
}

export async function rotateApiKey(db, { tenantId, keyId, actorKeyId = null, scopes, expiresAt, reasonCode = "rotation" }, now = Math.floor(Date.now() / 1000)) {
  if (typeof tenantId !== "string" || !tenantId.trim()) throw new TypeError("tenantId is required");
  if (typeof keyId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(keyId)) throw new TypeError("keyId is invalid");
  if (actorKeyId !== null && (typeof actorKeyId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(actorKeyId))) throw new TypeError("actorKeyId is invalid");
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("timestamp is invalid");
  if (!REVOCATION_REASONS.has(reasonCode)) throw new TypeError("reasonCode is invalid");
  const prior = await db.prepare(
    "SELECT id,label,scopes_json,expires_at FROM api_keys WHERE tenant_id=? AND id=? AND status='active' AND (expires_at IS NULL OR expires_at>?) LIMIT 1"
  ).bind(tenantId, keyId, now).first();
  if (!prior) return null;
  let priorScopes;
  try { priorScopes = JSON.parse(prior.scopes_json || "[]"); } catch { priorScopes = []; }
  if (!Array.isArray(priorScopes) || priorScopes.some((scope) => typeof scope !== "string")) throw new Error("stored_api_key_scopes_invalid");
  const nextScopes = scopes === undefined ? priorScopes : scopes;
  if (!Array.isArray(nextScopes) || nextScopes.length > 32 ||
      nextScopes.some((scope) => typeof scope !== "string" || !/^[a-z][a-z0-9:*._-]{0,63}$/.test(scope))) {
    throw new TypeError("scopes must be an array of valid scope names");
  }
  if (expiresAt !== undefined && expiresAt !== null && (!Number.isSafeInteger(expiresAt) || expiresAt <= now)) {
    throw new TypeError("expiresAt must be a future Unix timestamp");
  }
  const nextExpiry = expiresAt === undefined ? prior.expires_at : expiresAt;
  const normalizedScopes = [...new Set(nextScopes)].sort();
  const random = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
  let binary = "";
  for (const byte of random) binary += String.fromCharCode(byte);
  const rawKey = KEY_PREFIX + btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  const keyHash = await hashApiKey(rawKey);
  const nextKeyId = crypto.randomUUID();
  const statements = [
    db.prepare("UPDATE api_keys SET status='revoked' WHERE tenant_id=? AND id=? AND status='active' AND (expires_at IS NULL OR expires_at>?)")
      .bind(tenantId, keyId, now),
    db.prepare("INSERT INTO api_keys(id,tenant_id,label,key_prefix,key_hash,scopes_json,status,created_at,expires_at) SELECT ?,tenant_id,?,?,?,?, 'active',?,? FROM api_keys WHERE tenant_id=? AND id=? AND status='revoked' AND changes()=1")
      .bind(nextKeyId, prior.label, rawKey.slice(0, 16), keyHash, JSON.stringify(normalizedScopes), now, nextExpiry, tenantId, keyId),
    db.prepare("INSERT INTO audit_events(id,tenant_id,actor_key_id,action,resource_type,resource_id,outcome,metadata_json,occurred_at) SELECT ?,tenant_id,?,'api_key.rotated_from','api_key',?,'success',?,? FROM api_keys WHERE tenant_id=? AND id=? AND status='revoked' AND changes()=1")
      .bind(crypto.randomUUID(), actorKeyId, keyId, JSON.stringify({ replacementKeyId: nextKeyId, reasonCode }), now, tenantId, keyId),
    db.prepare("INSERT INTO audit_events(id,tenant_id,actor_key_id,action,resource_type,resource_id,outcome,metadata_json,occurred_at) SELECT ?,tenant_id,?,'api_key.rotated_to','api_key',?,'success',?,? FROM api_keys WHERE tenant_id=? AND id=? AND status='active' AND changes()=1")
      .bind(crypto.randomUUID(), actorKeyId, nextKeyId, JSON.stringify({ replacedKeyId: keyId, scopes: normalizedScopes, expiresAt: nextExpiry, reasonCode }), now, tenantId, nextKeyId),
  ];
  const results = await db.batch(statements);
  if (Number(results?.[0]?.meta?.changes || 0) !== 1) return null;
  if (results.some((result) => Number(result?.meta?.changes || 0) !== 1)) {
    throw new Error("api key rotation batch did not complete all fenced writes");
  }
  return { id: nextKeyId, key: rawKey, prefix: rawKey.slice(0, 16), scopes: normalizedScopes, expiresAt: nextExpiry, replacedKeyId: keyId };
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
  const touched = await db.prepare(
    "UPDATE api_keys SET last_used_at=? WHERE id=? AND tenant_id=? AND key_hash=? AND status='active' AND (expires_at IS NULL OR expires_at>?) AND EXISTS (SELECT 1 FROM tenants t WHERE t.id=api_keys.tenant_id AND t.status='active')"
  ).bind(now, row.key_id, row.tenant_id, keyHash, now).run();
  // Recheck authorization predicates in the write itself so a concurrent
  // revoke, expiry, or tenant suspension cannot pass on a stale SELECT.
  if (Number(touched.meta?.changes || 0) !== 1) return null;
  return { keyId: row.key_id, tenantId: row.tenant_id, scopes };
}

export function bearerToken(request) {
  const value = request.headers.get("authorization") || "";
  const match = /^Bearer ([A-Za-z0-9_-]+)$/.exec(value);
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

function parseScopes(value) {
  try {
    const scopes = JSON.parse(value || "[]");
    return Array.isArray(scopes) && scopes.every((scope) => typeof scope === "string") ? scopes : [];
  } catch {
    return [];
  }
}

export async function listApiKeys(db, tenantId, options = {}) {
  if (typeof tenantId !== "string" || !tenantId.trim()) throw new TypeError("tenantId is required");
  const limit = options.limit ?? 50;
  const after = options.after ?? "";
  const status = options.status ?? "";
  const scope = options.scope ?? "";
  const createdSince = options.createdSince;
  const createdUntil = options.createdUntil;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError("limit is 1-100");
  if (after && (typeof after !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(after))) {
    throw new TypeError("cursor is invalid");
  }
  if (status && !["active", "revoked"].includes(status)) throw new TypeError("status is invalid");
  if (scope && (typeof scope !== "string" || !/^[a-z][a-z0-9:*._-]{0,63}$/.test(scope))) {
    throw new TypeError("scope is invalid");
  }
  if (createdSince !== undefined && (!Number.isSafeInteger(createdSince) || createdSince < 0)) throw new TypeError("createdSince is invalid");
  if (createdUntil !== undefined && (!Number.isSafeInteger(createdUntil) || createdUntil < 0)) throw new TypeError("createdUntil is invalid");
  if (createdSince !== undefined && createdUntil !== undefined && createdUntil <= createdSince) throw new RangeError("created time window is invalid");

  const filters = ["tenant_id=?"];
  const filterArgs = [tenantId];
  if (status) { filters.push("status=?"); filterArgs.push(status); }
  if (scope) {
    filters.push("EXISTS (SELECT 1 FROM json_each(api_keys.scopes_json) WHERE value=?)");
    filterArgs.push(scope);
  }
  if (createdSince !== undefined) { filters.push("created_at>=?"); filterArgs.push(createdSince); }
  if (createdUntil !== undefined) { filters.push("created_at<?"); filterArgs.push(createdUntil); }

  let cursor = null;
  if (after) {
    cursor = await db.prepare(
      "SELECT id,created_at FROM api_keys WHERE " + filters.join(" AND ") + " AND id=? LIMIT 1"
    ).bind(...filterArgs, after).first();
    if (!cursor) throw new TypeError("cursor is invalid for the current API key filters");
  }

  const query = cursor
    ? db.prepare(
      "SELECT id,label,key_prefix,scopes_json,status,created_at,expires_at,last_used_at FROM api_keys WHERE " + filters.join(" AND ") + " AND (created_at<? OR (created_at=? AND id<?)) ORDER BY created_at DESC,id DESC LIMIT ?"
    ).bind(...filterArgs, cursor.created_at, cursor.created_at, cursor.id, limit + 1)
    : db.prepare(
      "SELECT id,label,key_prefix,scopes_json,status,created_at,expires_at,last_used_at FROM api_keys WHERE " + filters.join(" AND ") + " ORDER BY created_at DESC,id DESC LIMIT ?"
    ).bind(...filterArgs, limit + 1);
  const result = await query.all();
  const rows = result.results || [];
  const items = rows.slice(0, limit).map((row) => ({
    id: row.id,
    label: row.label,
    prefix: row.key_prefix,
    scopes: parseScopes(row.scopes_json),
    status: row.status,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
  }));
  return { items, nextCursor: rows.length > limit ? items.at(-1).id : null };
}

export async function revokeApiKey(db, tenantId, keyId, actorKeyId = null, now = Math.floor(Date.now() / 1000), reasonCode = "unspecified") {
  if (typeof tenantId !== "string" || !tenantId.trim()) throw new TypeError("tenantId is required");
  if (typeof keyId !== "string" || !keyId.trim() || keyId.length > 128) throw new TypeError("keyId is invalid");
  if (actorKeyId !== null && (typeof actorKeyId !== "string" || actorKeyId.length > 128)) throw new TypeError("actorKeyId is invalid");
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("timestamp is invalid");
  if (!REVOCATION_REASONS.has(reasonCode)) throw new TypeError("reasonCode is invalid");
  const revoke = db.prepare(
    "UPDATE api_keys SET status='revoked' WHERE tenant_id=? AND id=? AND status='active'"
  ).bind(tenantId, keyId);
  const audit = db.prepare(
    "INSERT INTO audit_events(id,tenant_id,actor_key_id,action,resource_type,resource_id,outcome,metadata_json,occurred_at) SELECT ?,tenant_id,?,'api_key.revoked','api_key',?,'success',?,? FROM api_keys WHERE tenant_id=? AND id=? AND status='revoked' AND changes()=1"
  ).bind(crypto.randomUUID(), actorKeyId, keyId, JSON.stringify({ reasonCode }), now, tenantId, keyId);
  const results = await db.batch([revoke, audit]);
  if (Number(results?.[0]?.meta?.changes || 0) !== 1) return false;
  if (Number(results?.[1]?.meta?.changes || 0) !== 1) throw new Error("api key audit write failed");
  return true;
}

export async function revokeApiKeys(db, tenantId, keyIds, actorKeyId = null, now = Math.floor(Date.now() / 1000), reasonCode = "unspecified") {
  if (typeof tenantId !== "string" || !tenantId.trim()) throw new TypeError("tenantId is required");
  if (!Array.isArray(keyIds) || keyIds.length < 1 || keyIds.length > 50) throw new TypeError("keyIds must contain 1-50 ids");
  if (new Set(keyIds).size !== keyIds.length || keyIds.some((id) =>
    typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id))) {
    throw new TypeError("keyIds must be unique valid ids");
  }
  if (actorKeyId !== null && (typeof actorKeyId !== "string" || actorKeyId.length > 128)) throw new TypeError("actorKeyId is invalid");
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("timestamp is invalid");
  if (!REVOCATION_REASONS.has(reasonCode)) throw new TypeError("reasonCode is invalid");

  const statements = [];
  for (const keyId of keyIds) {
    statements.push(db.prepare(
      "UPDATE api_keys SET status='revoked' WHERE tenant_id=? AND id=? AND status='active'"
    ).bind(tenantId, keyId));
    statements.push(db.prepare(
      "INSERT INTO audit_events(id,tenant_id,actor_key_id,action,resource_type,resource_id,outcome,metadata_json,occurred_at) SELECT ?,tenant_id,?,'api_key.revoked','api_key',?,'success',?,? FROM api_keys WHERE tenant_id=? AND id=? AND status='revoked' AND changes()=1"
    ).bind(crypto.randomUUID(), actorKeyId, keyId, JSON.stringify({ reasonCode }), now, tenantId, keyId));
  }
  const results = await db.batch(statements);
  let revokedCount = 0;
  for (let index = 0; index < keyIds.length; index += 1) {
    const changed = Number(results?.[index * 2]?.meta?.changes || 0);
    const audited = Number(results?.[index * 2 + 1]?.meta?.changes || 0);
    if (changed === 1 && audited !== 1) throw new Error("api key audit write failed");
    if (changed === 1) revokedCount += 1;
  }
  return { revokedCount, notFoundCount: keyIds.length - revokedCount };
}

function apiKeyJson(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  }});
}

export async function handleApiKeyRequest(request, db, identity) {
  if (!identity?.tenantId) return apiKeyJson({ error: "unauthorized" }, 401);
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, "");
  const scopes = identity.scopes || [];
  const has = (scope) => scopes.includes("*") || scopes.includes(scope);
  try {
    if (path === "/v1/api-keys/scopes" && request.method === "GET") {
      if (!has("keys:write") && !has("keys:admin")) return apiKeyJson({ error: "insufficient_scope" }, 403);
      const admin = has("keys:admin");
      const items = SCOPE_CATALOG.filter((item) => admin || scopes.includes(item.scope));
      return apiKeyJson({ items, wildcardAssignable: admin });
    }
    if (path === "/v1/api-keys" && request.method === "GET") {
      if (!has("keys:read")) return apiKeyJson({ error: "insufficient_scope" }, 403);
      const allowed = new Set(["limit", "after", "status", "scope", "createdSince", "createdUntil"]);
      if ([...url.searchParams.keys()].some((key) => !allowed.has(key))) throw new TypeError("unknown API key query parameter");
      for (const key of allowed) {
        const values = url.searchParams.getAll(key);
        if (values.length > 1) throw new TypeError(key + " must not be repeated");
        if (values.length === 1 && values[0] === "") throw new TypeError(key + " must not be empty");
      }
      const rawLimit = url.searchParams.get("limit");
      let limit = 50;
      if (rawLimit !== null) {
        if (!/^\d+$/.test(rawLimit)) throw new TypeError("limit must be an integer");
        limit = Number(rawLimit);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new RangeError("limit must be 1-100");
      }
      const parseTimestamp = (key) => {
        const raw = url.searchParams.get(key);
        if (raw === null) return undefined;
        if (!/^\d+$/.test(raw)) throw new TypeError(key + " must be an integer");
        const value = Number(raw);
        if (!Number.isSafeInteger(value)) throw new TypeError(key + " must be a safe integer");
        return value;
      };
      const createdSince = parseTimestamp("createdSince");
      const createdUntil = parseTimestamp("createdUntil");
      if (createdSince !== undefined && createdUntil !== undefined && createdUntil <= createdSince) throw new RangeError("created time window is invalid");
      return apiKeyJson(await listApiKeys(db, identity.tenantId, {
        limit,
        after: url.searchParams.get("after") ?? "",
        status: url.searchParams.get("status") ?? "",
        scope: url.searchParams.get("scope") ?? "",
        createdSince, createdUntil,
      }));
    }
    if (path === "/v1/api-keys" && request.method === "POST") {
      if (!has("keys:write")) return apiKeyJson({ error: "insufficient_scope" }, 403);
      const body = await request.json();
      const requestedScopes = body.scopes ?? [];
      const mayDelegate = has("keys:admin");
      if (!Array.isArray(requestedScopes)) throw new TypeError("scopes must be an array");
      if (!mayDelegate && requestedScopes.some((scope) => scope === "*" || !scopes.includes(scope))) {
        return apiKeyJson({ error: "scope_escalation_denied" }, 403);
      }
      const key = await issueApiKey(db, {
        tenantId: identity.tenantId,
        label: body.label,
        scopes: requestedScopes,
        expiresAt: body.expiresAt ?? null,
        actorKeyId: identity.keyId ?? null,
      });
      return apiKeyJson({ key }, 201);
    }
    if (path === "/v1/api-keys/revoke-batch" && request.method === "POST") {
      if (!has("keys:admin")) return apiKeyJson({ error: "insufficient_scope" }, 403);
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 8192) return apiKeyJson({ error: "request_too_large" }, 413);
      const body = JSON.parse(rawBody);
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          Object.keys(body).some((key) => key !== "keyIds" && key !== "reasonCode")) {
        throw new TypeError("only keyIds and reasonCode are supported");
      }
      const keyIds = body.keyIds;
      if (!Array.isArray(keyIds) || keyIds.length < 1 || keyIds.length > 50 ||
          new Set(keyIds).size !== keyIds.length ||
          keyIds.some((id) => typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id))) {
        throw new TypeError("keyIds must contain 1-50 unique valid ids");
      }
      const reasonCode = body.reasonCode === undefined ? "unspecified" : body.reasonCode;
      if (!REVOCATION_REASONS.has(reasonCode)) throw new TypeError("reasonCode is invalid");
      const result = await revokeApiKeys(db, identity.tenantId, keyIds, identity.keyId ?? null, Math.floor(Date.now() / 1000), reasonCode);
      return apiKeyJson({ ...result, reasonCode });
    }
    const rotateMatch = /^\/v1\/api-keys\/([^/]+)\/rotate$/.exec(path);
    if (rotateMatch && request.method === "POST") {
      if (!has("keys:write") && !has("keys:admin")) return apiKeyJson({ error: "insufficient_scope" }, 403);
      const keyId = decodeURIComponent(rotateMatch[1]);
      const admin = has("keys:admin");
      if (!admin && identity.keyId !== keyId) return apiKeyJson({ error: "key_rotation_forbidden" }, 403);
      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 4096) return apiKeyJson({ error: "request_too_large" }, 413);
      const body = rawBody ? JSON.parse(rawBody) : {};
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          Object.keys(body).some((key) => !["scopes", "expiresAt", "reasonCode"].includes(key))) {
        throw new TypeError("only scopes, expiresAt and reasonCode are supported");
      }
      if (!admin && body.scopes !== undefined &&
          (!Array.isArray(body.scopes) || body.scopes.some((scope) => scope === "*" || !scopes.includes(scope)))) {
        return apiKeyJson({ error: "scope_escalation_denied" }, 403);
      }
      const rotated = await rotateApiKey(db, {
        tenantId: identity.tenantId, keyId, actorKeyId: identity.keyId ?? null,
        scopes: body.scopes, expiresAt: body.expiresAt, reasonCode: body.reasonCode ?? "rotation",
      }, Math.floor(Date.now() / 1000));
      return rotated ? apiKeyJson({ key: rotated }, 200) : apiKeyJson({ error: "api_key_not_found_or_expired" }, 404);
    }
    const match = /^\/v1\/api-keys\/([^/]+)$/.exec(path);
    if (match && request.method === "DELETE") {
      if (!has("keys:write")) return apiKeyJson({ error: "insufficient_scope" }, 403);
      const keyId = decodeURIComponent(match[1]);
      let body = {};
      const rawBody = await request.text();
      if (rawBody.length > 2048) return apiKeyJson({ error: "request_too_large" }, 413);
      if (rawBody) {
        body = JSON.parse(rawBody);
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).some((key) => key !== "reasonCode")) throw new TypeError("only reasonCode is supported");
      }
      const reasonCode = body.reasonCode === undefined ? "unspecified" : body.reasonCode;
      const revoked = await revokeApiKey(db, identity.tenantId, keyId, identity.keyId ?? null, Math.floor(Date.now() / 1000), reasonCode);
      return revoked ? apiKeyJson({ status: "revoked", reasonCode }) : apiKeyJson({ error: "api_key_not_found" }, 404);
    }
    return apiKeyJson({ error: "not_found" }, 404);
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError || error instanceof SyntaxError || error instanceof URIError) return apiKeyJson({ error: "invalid_request", detail: error.message }, 400);
    if (error.message === "tenant does not exist or is not active") return apiKeyJson({ error: "tenant_not_active" }, 403);
    return apiKeyJson({ error: "api_key_service_unavailable" }, 503);
  }
}
