function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  }});
}

function validTenantId(value) {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
}

export async function previewAuditRetention(db, tenantId, { since, before }, now = Math.floor(Date.now() / 1000)) {
  if (!validTenantId(tenantId)) throw new TypeError("tenantId is invalid");
  if (!Number.isSafeInteger(since) || since < 0 ||
      !Number.isSafeInteger(before) || before <= since || before > now ||
      before - since > 366 * 86400) {
    throw new RangeError("retention preview window must be a bounded past interval of at most 366 days");
  }
  const row = await db.prepare(
    "SELECT COUNT(*) AS eligible_count,MIN(occurred_at) AS oldest_event_at,MAX(occurred_at) AS newest_event_at FROM audit_events WHERE tenant_id=? AND occurred_at>=? AND occurred_at<?"
  ).bind(tenantId, since, before).first();
  return {
    previewOnly: true,
    window: { since, before },
    eligibleCount: Number(row?.eligible_count || 0),
    oldestEventAt: row?.oldest_event_at === null || row?.oldest_event_at === undefined ? null : Number(row.oldest_event_at),
    newestEventAt: row?.newest_event_at === null || row?.newest_event_at === undefined ? null : Number(row.newest_event_at),
  };
}

export async function handleAuditRetentionPreviewRequest(request, db, identity, now = Math.floor(Date.now() / 1000)) {
  if (!identity?.tenantId) return json({ error: "unauthorized" }, 401);
  const url = new URL(request.url);
  if (request.method !== "GET" || url.pathname !== "/v1/audit/retention/preview") return json({ error: "not_found" }, 404);
  if (!(identity.scopes || []).some((scope) => scope === "*" || scope === "audit:read")) {
    return json({ error: "insufficient_scope" }, 403);
  }
  const allowed = new Set(["since", "before"]);
  const entries = [...url.searchParams.entries()];
  if (entries.some(([key, value]) => !allowed.has(key) || value === "") ||
      [...allowed].some((key) => url.searchParams.getAll(key).length > 1)) {
    return json({ error: "invalid_retention_parameter" }, 400);
  }
  const integer = (key) => {
    const raw = url.searchParams.get(key);
    if (raw === null || !/^\\d+$/.test(raw)) throw new TypeError(key + " must be an integer");
    const value = Number(raw);
    if (!Number.isSafeInteger(value)) throw new TypeError(key + " must be a safe integer");
    return value;
  };
  try {
    const result = await previewAuditRetention(db, identity.tenantId, {
      since: integer("since"), before: integer("before"),
    }, now);
    return json(result);
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return json({ error: "invalid_request", detail: error.message }, 400);
    return json({ error: "audit_retention_unavailable" }, 503);
  }
}
