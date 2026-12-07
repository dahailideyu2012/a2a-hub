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
function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

export async function getUsageSummary(db, tenantId, now = Math.floor(Date.now() / 1000)) {
  validId(tenantId, "tenantId");
  const start = monthStart(now);
  const row = await db.prepare("SELECT t.plan_code, COALESCE(SUM(u.units),0) AS used FROM tenants t LEFT JOIN usage_events u ON u.tenant_id=t.id AND u.occurred_at>=? WHERE t.id=? GROUP BY t.id,t.plan_code")
    .bind(start, tenantId).first();
  if (!row) return null;
  const limit = PLAN_LIMITS[row.plan_code] ?? PLAN_LIMITS.free;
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
  const tenant = await db.prepare("SELECT plan_code FROM tenants WHERE id=? AND status='active'").bind(tenantId).first();
  if (!tenant) {
    const error = new Error("tenant_inactive");
    error.code = "tenant_inactive";
    throw error;
  }
  const limit = PLAN_LIMITS[tenant.plan_code] ?? PLAN_LIMITS.free;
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
  const limit = PLAN_LIMITS[(await db.prepare("SELECT plan_code FROM tenants WHERE id=? AND status='active'").bind(tenantId).first())?.plan_code] ?? PLAN_LIMITS.free;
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

export async function handleUsageRequest(request, db, identity) {
  if (!identity?.tenantId) return json({ error: "unauthorized" }, 401);
  const url = new URL(request.url);
  if (url.pathname !== "/v1/usage" || request.method !== "GET") return json({ error: "not_found" }, 404);
  if (!(identity.scopes || []).some((s) => s === "*" || s === "usage:read")) return json({ error: "insufficient_scope" }, 403);
  const usage = await getUsageSummary(db, identity.tenantId);
  return usage ? json({ usage }) : json({ error: "tenant_not_found" }, 404);
}
export { PLAN_LIMITS };
