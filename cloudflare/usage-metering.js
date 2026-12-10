const PLAN_LIMITS = Object.freeze({ free: 1000, pro: 100000, business: 1000000 });
const EVENT_TYPES = new Set(["message.accepted", "message.delivered", "task.submitted", "task.completed", "agent.execution"]);

function monthStart(timestamp) {
  const date = new Date(timestamp * 1000);
  return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 1000);
}
function validId(value, name, max = 128) {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new TypeError(name + " is invalid");
  return value.trim();
}
function resolvePlanLimit(row) {
  const configured = row?.included_units;
  if (configured !== null && configured !== undefined) {
    const value = Number(configured);
    if (Number.isSafeInteger(value) && value >= 0) return value;
  }
  return PLAN_LIMITS[row?.plan_code] ?? PLAN_LIMITS.free;
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

export async function getUsageSummary(db, tenantId, now = Math.floor(Date.now() / 1000)) {
  validId(tenantId, "tenantId");
  const start = monthStart(now);
  const row = await db.prepare("SELECT t.plan_code,p.included_units,COALESCE(SUM(u.units),0) AS used FROM tenants t LEFT JOIN plan_catalog p ON p.plan_code=t.plan_code AND p.active=1 LEFT JOIN usage_events u ON u.tenant_id=t.id AND u.occurred_at>=? WHERE t.id=? AND t.status='active' GROUP BY t.id,t.plan_code,p.included_units")
    .bind(start, tenantId).first();
  if (!row) return null;
  const limit = resolvePlanLimit(row);
  const used = Number(row.used || 0);
  return { tenantId, plan: row.plan_code, periodStart: start, used, limit, remaining: Math.max(0, limit - used), exceeded: used >= limit };
}

export async function prepareUsageReservation(db, input, now = Math.floor(Date.now() / 1000)) {
  const tenantId = validId(input?.tenantId, "tenantId");
  const requestId = validId(input?.requestId, "requestId", 256);
  const eventType = validId(input?.eventType, "eventType");
  if (!EVENT_TYPES.has(eventType)) throw new TypeError("eventType is unsupported");
  const units = input.units ?? 1;
  if (!Number.isSafeInteger(units) || units < 1 || units > 1000000) throw new RangeError("units must be between 1 and 1000000");
  const tenant = await db.prepare("SELECT t.plan_code,p.included_units FROM tenants t LEFT JOIN plan_catalog p ON p.plan_code=t.plan_code AND p.active=1 WHERE t.id=? AND t.status='active'").bind(tenantId).first();
  if (!tenant) {
    const error = new Error("tenant_inactive");
    error.code = "tenant_inactive";
    throw error;
  }
  const limit = resolvePlanLimit(tenant);
  const periodStart = monthStart(now);
  const id = crypto.randomUUID();
  const apiKeyId = input.apiKeyId ?? null;
  const agentId = input.agentId ?? null;
  const statement = db.prepare(
    "INSERT INTO usage_events(id,tenant_id,api_key_id,agent_id,event_type,units,request_id,occurred_at) SELECT ?,t.id,?,?,?,?,?,? FROM tenants t WHERE t.id=? AND t.status='active' AND (SELECT COALESCE(SUM(units),0) FROM usage_events WHERE tenant_id=t.id AND occurred_at>=?) + ? <= ? ON CONFLICT(tenant_id,request_id) DO NOTHING"
  ).bind(id, apiKeyId, agentId, eventType, units, requestId, now, tenantId, periodStart, units, limit);
  return { statement, tenantId, requestId, apiKeyId, agentId, eventType, units, limit, periodStart };
}

export async function recordUsage(db, input, now = Math.floor(Date.now() / 1000)) {
  const tenantId = validId(input?.tenantId, "tenantId");
  const requestId = validId(input?.requestId, "requestId");
  const eventType = validId(input?.eventType, "eventType");
  if (!EVENT_TYPES.has(eventType)) throw new TypeError("eventType is unsupported");
  const units = input.units ?? 1;
  if (!Number.isSafeInteger(units) || units < 1 || units > 1000000) throw new RangeError("units must be between 1 and 1000000");
  const periodStart = monthStart(now);
  const rowId = crypto.randomUUID();
  const tenant = await db.prepare("SELECT t.plan_code,p.included_units FROM tenants t LEFT JOIN plan_catalog p ON p.plan_code=t.plan_code AND p.active=1 WHERE t.id=? AND t.status='active'").bind(tenantId).first();
  if (!tenant) return { accepted: false, reason: "tenant_inactive" };
  const limit = resolvePlanLimit(tenant);
  const inserted = await db.prepare(
    "INSERT INTO usage_events(id,tenant_id,api_key_id,agent_id,event_type,units,request_id,occurred_at) SELECT ?,t.id,?,?,?,?,?,? FROM tenants t WHERE t.id=? AND t.status='active' AND (SELECT COALESCE(SUM(units),0) FROM usage_events WHERE tenant_id=t.id AND occurred_at>=?) + ? <= ? ON CONFLICT(tenant_id,request_id) DO NOTHING"
  ).bind(rowId, input.apiKeyId ?? null, input.agentId ?? null, eventType, units, requestId, now, tenantId, periodStart, units, limit).run();
  const existing = await db.prepare("SELECT id,units,event_type,api_key_id,agent_id FROM usage_events WHERE tenant_id=? AND request_id=? LIMIT 1").bind(tenantId, requestId).first();
  if (existing) {
    const sameRequest = Number(existing.units) === units && existing.event_type === eventType &&
      (existing.api_key_id ?? null) === (input.apiKeyId ?? null) &&
      (existing.agent_id ?? null) === (input.agentId ?? null);
    if (!sameRequest) {
      const error = new Error("requestId reused with different usage data");
      error.code = "idempotency_conflict";
      throw error;
    }
    return { accepted: true, replayed: existing.id !== rowId, eventId: existing.id, usage: await getUsageSummary(db, tenantId, now) };
  }
  if (Number(inserted.meta?.changes || 0) === 0) {
    const tenant = await db.prepare("SELECT id,status FROM tenants WHERE id=?").bind(tenantId).first();
    if (!tenant || tenant.status !== "active") return { accepted: false, reason: "tenant_inactive" };
    return { accepted: false, reason: "quota_exceeded", usage: await getUsageSummary(db, tenantId, now) };
  }
  return { accepted: true, replayed: false, eventId: rowId, usage: await getUsageSummary(db, tenantId, now) };
}

export async function listUsageEvents(db, tenantId, options = {}, now = Math.floor(Date.now() / 1000)) {
  validId(tenantId, "tenantId");
  const since = options.since ?? monthStart(now);
  const until = options.until ?? now + 1;
  const limit = options.limit ?? 50;
  const after = options.after ?? "";
  const eventType = options.eventType ?? "";
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(until) || until <= since) {
    throw new RangeError("usage event time range is invalid");
  }
  if (until - since > 366 * 24 * 60 * 60) throw new RangeError("usage event range cannot exceed 366 days");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError("limit must be between 1 and 100");
  if (after && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(after)) throw new TypeError("after cursor is invalid");
  if (eventType && !EVENT_TYPES.has(eventType)) throw new TypeError("eventType is unsupported");
  const rows = await db.prepare(
    "SELECT id,event_type,units,agent_id,occurred_at FROM usage_events WHERE tenant_id=? AND occurred_at>=? AND occurred_at<? AND id>? AND (?='' OR event_type=?) ORDER BY id LIMIT ?"
  ).bind(tenantId, since, until, after, eventType, eventType, limit + 1).all();
  const found = rows.results || [];
  const items = found.slice(0, limit).map((row) => ({
    id: row.id,
    eventType: row.event_type,
    units: Number(row.units),
    agentId: row.agent_id ?? null,
    occurredAt: Number(row.occurred_at),
  }));
  return { items, nextCursor: found.length > limit ? items.at(-1).id : null, period: { since, until } };
}

export async function getUsageBreakdown(db, tenantId, options = {}, now = Math.floor(Date.now() / 1000)) {
  validId(tenantId, "tenantId");
  const since = options.since ?? monthStart(now);
  const until = options.until ?? now + 1;
  const limit = options.limit ?? 50;
  const dimension = options.dimension ?? "agent";
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(until) || until <= since) throw new RangeError("usage event time range is invalid");
  if (until - since > 366 * 24 * 60 * 60) throw new RangeError("usage event range cannot exceed 366 days");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError("limit must be between 1 and 100");
  if (dimension !== "agent" && dimension !== "apiKey") throw new TypeError("dimension is unsupported");
  const column = dimension === "agent" ? "agent_id" : "api_key_id";
  const rows = await db.prepare("SELECT " + column + " AS dimension_id,COALESCE(SUM(units),0) AS used_units,COUNT(*) AS event_count FROM usage_events WHERE tenant_id=? AND occurred_at>=? AND occurred_at<? GROUP BY " + column + " ORDER BY used_units DESC,dimension_id ASC LIMIT ?").bind(tenantId, since, until, limit).all();
  return {
    dimension, period: { since, until },
    items: (rows.results || []).map((row) => ({ id: row.dimension_id ?? null, used: Number(row.used_units || 0), events: Number(row.event_count || 0) })),
  };
}

export async function handleUsageRequest(request, db, identity) {
  if (!identity?.tenantId) return json({ error: "unauthorized" }, 401);
  const url = new URL(request.url);
  if (request.method !== "GET" || !["/v1/usage", "/v1/usage/events", "/v1/usage/breakdown"].includes(url.pathname)) {
    return json({ error: "not_found" }, 404);
  }
  if (!(identity.scopes || []).some((s) => s === "*" || s === "usage:read")) return json({ error: "insufficient_scope" }, 403);
  if (url.pathname === "/v1/usage/breakdown") {
    const allowed = new Set(["since", "until", "limit", "dimension"]);
    if ([...url.searchParams.keys()].some((key) => !allowed.has(key)) ||
        [...allowed].some((key) => url.searchParams.getAll(key).length > 1) ||
        [...url.searchParams.entries()].some(([, value]) => value === "")) {
      return json({ error: "invalid_usage_parameter" }, 400);
    }
    const parseInteger = (name) => {
      const raw = url.searchParams.get(name);
      if (raw === null) return undefined;
      if (!/^\\d+$/.test(raw)) throw new TypeError(name + " must be an integer");
      const value = Number(raw);
      if (!Number.isSafeInteger(value)) throw new TypeError(name + " must be a safe integer");
      return value;
    };
    try {
      return json(await getUsageBreakdown(db, identity.tenantId, {
        since: parseInteger("since"), until: parseInteger("until"),
        limit: parseInteger("limit"), dimension: url.searchParams.get("dimension") || "agent",
      }));
    } catch (error) {
      if (error instanceof TypeError || error instanceof RangeError) return json({ error: "invalid_request", detail: error.message }, 400);
      return json({ error: "usage_unavailable" }, 503);
    }
  }
  if (url.pathname === "/v1/usage/events") {
    const allowed = new Set(["since", "until", "limit", "after", "eventType"]);
    if ([...url.searchParams.keys()].some((key) => !allowed.has(key))) return json({ error: "invalid_usage_parameter" }, 400);
    const parseInteger = (name) => {
      const raw = url.searchParams.get(name);
      if (raw === null) return undefined;
      if (!/^\d+$/.test(raw)) throw new TypeError(name + " must be an integer");
      const value = Number(raw);
      if (!Number.isSafeInteger(value)) throw new TypeError(name + " must be a safe integer");
      return value;
    };
    try {
      const result = await listUsageEvents(db, identity.tenantId, {
        since: parseInteger("since"),
        until: parseInteger("until"),
        limit: parseInteger("limit"),
        after: url.searchParams.get("after") || "",
        eventType: url.searchParams.get("eventType") || "",
      });
      return json(result);
    } catch (error) {
      if (error instanceof TypeError || error instanceof RangeError) return json({ error: "invalid_request", detail: error.message }, 400);
      return json({ error: "usage_unavailable" }, 503);
    }
  }
  const usage = await getUsageSummary(db, identity.tenantId);
  return usage ? json({ usage }) : json({ error: "tenant_not_found" }, 404);
}
export { PLAN_LIMITS };
