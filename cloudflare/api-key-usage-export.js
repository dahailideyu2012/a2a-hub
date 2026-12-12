function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}
function validId(value, name) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) throw new TypeError(name + " is invalid");
  return value;
}
function monthStart(timestamp) {
  const date = new Date(timestamp * 1000);
  return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 1000);
}
function csvField(value) {
  let text = String(value ?? "");
  if (/^[\s]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}
function csvResponse(rows) {
  const lines = ["id,event_type,units,agent_id,api_key_id,occurred_at"];
  for (const row of rows) lines.push([row.id, row.event_type, row.units, row.agent_id, row.api_key_id, row.occurred_at].map(csvField).join(","));
  return new Response(lines.join("\r\n") + "\r\n", { status: 200, headers: {
    "content-type": "text/csv; charset=utf-8",
    "content-disposition": 'attachment; filename="api-key-usage-events.csv"',
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  }});
}

export async function exportApiKeyUsageEventsCsv(db, tenantId, apiKeyId, {
  since, until, limit = 5000, now = Math.floor(Date.now() / 1000),
} = {}) {
  validId(tenantId, "tenantId");
  validId(apiKeyId, "apiKeyId");
  const start = since ?? monthStart(now);
  const end = until ?? now + 1;
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(end) || end <= start || end - start > 366 * 86400) {
    throw new RangeError("usage time range is invalid or exceeds 366 days");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 5000) throw new RangeError("export limit must be 1-5000");
  // Include revoked keys: their historical usage remains billable and auditable.
  const key = await db.prepare("SELECT id FROM api_keys WHERE tenant_id=? AND id=? LIMIT 1").bind(tenantId, apiKeyId).first();
  if (!key) return null;
  const result = await db.prepare("SELECT id,event_type,units,agent_id,api_key_id,occurred_at FROM usage_events WHERE tenant_id=? AND api_key_id=? AND occurred_at>=? AND occurred_at<? ORDER BY occurred_at ASC,id ASC LIMIT ?")
    .bind(tenantId, apiKeyId, start, end, limit).all();
  return csvResponse(result.results || []);
}

export async function handleApiKeyUsageExportRequest(request, db, identity, apiKeyId) {
  if (!identity?.tenantId) return json({ error: "unauthorized" }, 401);
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  const scopes = identity.scopes || [];
  if (!scopes.includes("*") && (!scopes.includes("keys:read") || !scopes.includes("usage:read"))) return json({ error: "insufficient_scope" }, 403);
  let id;
  try { id = decodeURIComponent(apiKeyId); validId(id, "apiKeyId"); }
  catch { return json({ error: "invalid_api_key_id" }, 400); }
  const url = new URL(request.url);
  const allowed = new Set(["since", "until", "limit"]);
  if ([...url.searchParams.keys()].some((key) => !allowed.has(key)) ||
      [...allowed].some((key) => url.searchParams.getAll(key).length > 1) ||
      [...url.searchParams.entries()].some(([, value]) => value === "")) return json({ error: "invalid_usage_parameter" }, 400);
  const parse = (name) => {
    const raw = url.searchParams.get(name);
    if (raw === null) return undefined;
    if (!/^\d+$/.test(raw)) throw new TypeError(name + " must be an integer");
    const value = Number(raw);
    if (!Number.isSafeInteger(value)) throw new TypeError(name + " must be a safe integer");
    return value;
  };
  try {
    const response = await exportApiKeyUsageEventsCsv(db, identity.tenantId, id, {
      since: parse("since"), until: parse("until"), limit: parse("limit"),
    });
    return response || json({ error: "api_key_not_found" }, 404);
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return json({ error: "invalid_request", detail: error.message }, 400);
    return json({ error: "usage_unavailable" }, 503);
  }
}
