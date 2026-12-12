const ACTION = /^[a-z][a-z0-9._:-]{0,95}$/;
const RESOURCE = /^[a-z][a-z0-9._:-]{0,63}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const OUTCOMES = new Set(["success", "denied", "failure"]);

function safeMetadata(value) {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new TypeError("metadata must be an object");
  const serialized = JSON.stringify(value);
  if (serialized.length > 4096) throw new RangeError("metadata exceeds 4096 characters");
  const parsed = JSON.parse(serialized);
  const forbidden = /secret|token|credential|authorization|api.?key|payload|request.?body/i;
  const visit = (item) => {
    if (!item || typeof item !== "object") return;
    for (const [key, child] of Object.entries(item)) {
      if (forbidden.test(key)) throw new TypeError("sensitive metadata field is not allowed");
      visit(child);
    }
  };
  visit(parsed);
  return parsed;
}

export async function appendAuditEvent(db, input, now = Math.floor(Date.now() / 1000)) {
  const tenantId = input?.tenantId;
  if (typeof tenantId !== "string" || !ID.test(tenantId)) throw new TypeError("tenantId is invalid");
  if (typeof input.action !== "string" || !ACTION.test(input.action)) throw new TypeError("action is invalid");
  if (typeof input.resourceType !== "string" || !RESOURCE.test(input.resourceType)) throw new TypeError("resourceType is invalid");
  if (!OUTCOMES.has(input.outcome)) throw new TypeError("outcome is invalid");
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("timestamp is invalid");
  const resourceId = input.resourceId ?? null;
  const actorKeyId = input.actorKeyId ?? null;
  if (resourceId !== null && (typeof resourceId !== "string" || !ID.test(resourceId))) throw new TypeError("resourceId is invalid");
  if (actorKeyId !== null && (typeof actorKeyId !== "string" || !ID.test(actorKeyId))) throw new TypeError("actorKeyId is invalid");
  const metadata = safeMetadata(input.metadata);
  const id = crypto.randomUUID();
  await db.prepare(
    "INSERT INTO audit_events(id,tenant_id,actor_key_id,action,resource_type,resource_id,outcome,metadata_json,occurred_at) SELECT ?,id,?,?,?,?,?,?,? FROM tenants WHERE id=?"
  ).bind(id, actorKeyId, input.action, input.resourceType, resourceId, input.outcome, JSON.stringify(metadata), now, tenantId).run();
  return { id, occurredAt: now };
}

export async function listAuditEvents(db, tenantId, options = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId)) throw new TypeError("tenantId is invalid");
  const limit = options.limit ?? 50;
  const since = options.since ?? 0;
  const until = options.until ?? Math.floor(Date.now() / 1000) + 1;
  const after = options.after ?? "";
  const action = options.action ?? "";
  const resourceType = options.resourceType ?? "";
  const outcome = options.outcome ?? "";
  const actorKeyId = options.actorKeyId ?? "";
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError("limit must be 1-100");
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(until) || until <= since || until - since > 366 * 86400) throw new RangeError("time range is invalid or exceeds 366 days");
  if (after && !ID.test(after)) throw new TypeError("cursor is invalid");
  if (action && !ACTION.test(action)) throw new TypeError("action is invalid");
  if (resourceType && !RESOURCE.test(resourceType)) throw new TypeError("resourceType is invalid");
  if (outcome && !OUTCOMES.has(outcome)) throw new TypeError("outcome is invalid");
  if (actorKeyId && !ID.test(actorKeyId)) throw new TypeError("actorKeyId is invalid");
  const result = await db.prepare(
    "SELECT id,actor_key_id,action,resource_type,resource_id,outcome,metadata_json,occurred_at FROM audit_events WHERE tenant_id=? AND occurred_at>=? AND occurred_at<? AND id>? AND (?='' OR action=?) AND (?='' OR resource_type=?) AND (?='' OR outcome=?) AND (?='' OR actor_key_id=?) ORDER BY id ASC LIMIT ?"
  ).bind(tenantId, since, until, after, action, action, resourceType, resourceType, outcome, outcome, actorKeyId, actorKeyId, limit + 1).all();
  const rows = result.results || [];
  const items = rows.slice(0, limit).map((row) => {
    let metadata = {};
    try { metadata = safeMetadata(JSON.parse(row.metadata_json || "{}")); } catch { metadata = {}; }
    return { id: row.id, actorKeyId: row.actor_key_id ?? null, action: row.action,
      resourceType: row.resource_type, resourceId: row.resource_id ?? null,
      outcome: row.outcome, metadata, occurredAt: Number(row.occurred_at) };
  });
  return { items, nextCursor: rows.length > limit ? items.at(-1).id : null };
}

function csvField(value) {
  let text = String(value ?? "");
  if (/^[\t\r\n]/.test(text) || /^[\s]*[=+@-]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

export async function exportAuditEventsCsv(db, tenantId, options = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId)) throw new TypeError("tenantId is invalid");
  const limit = options.limit ?? 5000;
  const now = Math.floor(Date.now() / 1000);
  const until = options.until ?? now + 1;
  const since = options.since ?? Math.max(0, until - 366 * 86400);
  const action = options.action ?? "";
  const resourceType = options.resourceType ?? "";
  const outcome = options.outcome ?? "";
  const actorKeyId = options.actorKeyId ?? "";
  if (!Number.isInteger(limit) || limit < 1 || limit > 5000) throw new RangeError("limit must be 1-5000");
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(until) || until <= since || until - since > 366 * 86400) {
    throw new RangeError("time range is invalid or exceeds 366 days");
  }
  if (action && !ACTION.test(action)) throw new TypeError("action is invalid");
  if (resourceType && !RESOURCE.test(resourceType)) throw new TypeError("resourceType is invalid");
  if (outcome && !OUTCOMES.has(outcome)) throw new TypeError("outcome is invalid");
  if (actorKeyId && !ID.test(actorKeyId)) throw new TypeError("actorKeyId is invalid");

  const result = await db.prepare(
    "SELECT id,actor_key_id,action,resource_type,resource_id,outcome,occurred_at FROM audit_events WHERE tenant_id=? AND occurred_at>=? AND occurred_at<? AND (?='' OR action=?) AND (?='' OR resource_type=?) AND (?='' OR outcome=?) AND (?='' OR actor_key_id=?) ORDER BY occurred_at DESC,id DESC LIMIT ?",
  ).bind(tenantId, since, until, action, action, resourceType, resourceType, outcome, outcome, actorKeyId, actorKeyId, limit).all();
  const columns = ["id", "actor_key_id", "action", "resource_type", "resource_id", "outcome", "occurred_at"];
  const rows = [columns.join(","), ...(result.results || []).map((row) => [
    row.id, row.actor_key_id, row.action, row.resource_type, row.resource_id, row.outcome, row.occurred_at,
  ].map(csvField).join(","))];
  return new Response(rows.join("\r\n") + "\r\n", {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="audit-events.csv"',
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export async function handleAuditCsvExportRequest(request, db, identity) {
  if (!identity?.tenantId) return json({ error: "unauthorized" }, 401);
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  if (!(identity.scopes || []).some((scope) => scope === "*" || scope === "audit:read")) return json({ error: "insufficient_scope" }, 403);
  const url = new URL(request.url);
  const allowed = new Set(["since", "until", "limit", "action", "resourceType", "outcome", "actorKeyId"]);
  const keys = [...url.searchParams.keys()];
  if (keys.some((key) => !allowed.has(key)) || [...allowed].some((key) => url.searchParams.getAll(key).length > 1) ||
      [...url.searchParams.entries()].some(([, value]) => value === "")) return json({ error: "invalid_audit_parameter" }, 400);
  const integer = (key) => {
    const raw = url.searchParams.get(key);
    if (raw === null) return undefined;
    if (!/^\d+$/.test(raw)) throw new TypeError(key + " must be an integer");
    const value = Number(raw);
    if (!Number.isSafeInteger(value)) throw new TypeError(key + " must be a safe integer");
    return value;
  };
  try {
    return await exportAuditEventsCsv(db, identity.tenantId, {
      since: integer("since"), until: integer("until"), limit: integer("limit"),
      action: url.searchParams.get("action") || "",
      resourceType: url.searchParams.get("resourceType") || "",
      outcome: url.searchParams.get("outcome") || "",
      actorKeyId: url.searchParams.get("actorKeyId") || "",
    });
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return json({ error: "invalid_request", detail: error.message }, 400);
    return json({ error: "audit_export_unavailable" }, 503);
  }
}

export async function handleAuditRequest(request, db, identity) {
  if (!identity?.tenantId) return json({ error: "unauthorized" }, 401);
  if (request.method !== "GET" || new URL(request.url).pathname !== "/v1/audit/events") return json({ error: "not_found" }, 404);
  if (!(identity.scopes || []).some((scope) => scope === "*" || scope === "audit:read")) return json({ error: "insufficient_scope" }, 403);
  const url = new URL(request.url);
  const allowed = new Set(["since", "until", "limit", "after", "action", "resourceType", "outcome", "actorKeyId"]);
  const keys = [...url.searchParams.keys()];
  if (keys.some((key) => !allowed.has(key)) || [...allowed].some((key) => url.searchParams.getAll(key).length > 1) ||
      [...url.searchParams.entries()].some(([, value]) => value === "")) return json({ error: "invalid_audit_parameter" }, 400);
  const integer = (key) => {
    const raw = url.searchParams.get(key);
    if (raw === null) return undefined;
    if (!/^\d+$/.test(raw)) throw new TypeError(key + " must be an integer");
    const value = Number(raw);
    if (!Number.isSafeInteger(value)) throw new TypeError(key + " must be a safe integer");
    return value;
  };
  try {
    return json(await listAuditEvents(db, identity.tenantId, {
      since: integer("since"), until: integer("until"), limit: integer("limit"),
      after: url.searchParams.get("after") || "", action: url.searchParams.get("action") || "",
      resourceType: url.searchParams.get("resourceType") || "", outcome: url.searchParams.get("outcome") || "",
      actorKeyId: url.searchParams.get("actorKeyId") || "",
    }));
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return json({ error: "invalid_request", detail: error.message }, 400);
    return json({ error: "audit_unavailable" }, 503);
  }
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff",
  }});
}
