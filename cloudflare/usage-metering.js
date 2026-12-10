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
  const apiKeyId = options.apiKeyId ?? "";
  const agentId = options.agentId ?? "";
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(until) || until <= since) {
    throw new RangeError("usage event time range is invalid");
  }
  if (until - since > 366 * 24 * 60 * 60) throw new RangeError("usage event range cannot exceed 366 days");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError("limit must be between 1 and 100");
  if (after && (typeof after !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(after))) throw new TypeError("after cursor is invalid");
  if (eventType && !EVENT_TYPES.has(eventType)) throw new TypeError("eventType is unsupported");
  const validFilterId = (value) => !value || (typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value));
  if (!validFilterId(apiKeyId)) throw new TypeError("apiKeyId is invalid");
  if (!validFilterId(agentId)) throw new TypeError("agentId is invalid");

  let afterAt = since;
  if (after) {
    const cursorClauses = ["tenant_id=?", "id=?", "occurred_at>=?", "occurred_at<?"];
    const cursorArgs = [tenantId, after, since, until];
    if (eventType) { cursorClauses.push("event_type=?"); cursorArgs.push(eventType); }
    if (apiKeyId) { cursorClauses.push("api_key_id=?"); cursorArgs.push(apiKeyId); }
    if (agentId) { cursorClauses.push("agent_id=?"); cursorArgs.push(agentId); }
    const cursor = await db.prepare(
      "SELECT id,occurred_at FROM usage_events WHERE " + cursorClauses.join(" AND ") + " LIMIT 1"
    ).bind(...cursorArgs).first();
    if (!cursor) throw new TypeError("after cursor is invalid");
    afterAt = Number(cursor.occurred_at);
    if (!Number.isSafeInteger(afterAt) || afterAt < since || afterAt >= until) throw new TypeError("after cursor is invalid");
  }

  const clauses = ["tenant_id=?", "occurred_at>=?", "occurred_at<?", "(occurred_at>? OR (occurred_at=? AND id>?))"];
  const args = [tenantId, since, until, afterAt, afterAt, after];
  if (eventType) { clauses.push("event_type=?"); args.push(eventType); }
  if (apiKeyId) { clauses.push("api_key_id=?"); args.push(apiKeyId); }
  if (agentId) { clauses.push("agent_id=?"); args.push(agentId); }
  args.push(limit + 1);
  const rows = await db.prepare(
    "SELECT id,event_type,units,api_key_id,agent_id,occurred_at FROM usage_events WHERE " + clauses.join(" AND ") + " ORDER BY occurred_at ASC,id ASC LIMIT ?"
  ).bind(...args).all();
  const found = rows.results || [];
  const items = found.slice(0, limit).map((row) => ({
    id: row.id,
    eventType: row.event_type,
    units: Number(row.units),
    apiKeyId: row.api_key_id ?? null,
    agentId: row.agent_id ?? null,
    occurredAt: Number(row.occurred_at),
  }));
  return { items, nextCursor: found.length > limit ? items.at(-1).id : null, period: { since, until } };
}

export async function getApiKeyUsageSummary(db,tenantId,apiKeyId,options={},now=Math.floor(Date.now()/1000)){
  validId(tenantId,"tenantId");
  validId(apiKeyId,"apiKeyId");
  if(!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(apiKeyId))throw new TypeError("apiKeyId is invalid");
  const since=options.since??monthStart(now);
  const until=options.until??now+1;
  if(!Number.isSafeInteger(since)||since<0||!Number.isSafeInteger(until)||until<=since)throw new RangeError("usage event time range is invalid");
  if(until-since>366*24*60*60)throw new RangeError("usage event range cannot exceed 366 days");
  const row=await db.prepare("SELECT k.id AS api_key_id,k.label,k.status,COALESCE(SUM(u.units),0) AS used_units,COUNT(u.id) AS event_count,MIN(u.occurred_at) AS first_used_at,MAX(u.occurred_at) AS last_used_at FROM api_keys k LEFT JOIN usage_events u ON u.tenant_id=k.tenant_id AND u.api_key_id=k.id AND u.occurred_at>=? AND u.occurred_at<? WHERE k.tenant_id=? AND k.id=? GROUP BY k.id,k.label,k.status LIMIT 1")
    .bind(since,until,tenantId,apiKeyId).first();
  if(!row)return null;
  return {apiKeyId:row.api_key_id,label:row.label,status:row.status,period:{since,until},used:Number(row.used_units||0),events:Number(row.event_count||0),firstUsedAt:row.first_used_at??null,lastUsedAt:row.last_used_at??null};
}

export async function handleUsageRequest(request, db, identity) {
  if (!identity?.tenantId) return json({ error: "unauthorized" }, 401);
  const url = new URL(request.url);
  const apiKeyUsageMatch = /^\/v1\/usage\/api-keys\/([^/]+)$/.exec(url.pathname);
  if (request.method !== "GET" || (url.pathname !== "/v1/usage" && url.pathname !== "/v1/usage/events" && !apiKeyUsageMatch)) {
    return json({ error: "not_found" }, 404);
  }
  if (!(identity.scopes || []).some((s) => s === "*" || s === "usage:read")) return json({ error: "insufficient_scope" }, 403);
  if(apiKeyUsageMatch){
    const allowed=new Set(["since","until"]),keys=[...url.searchParams.keys()];
    if(keys.some(key=>!allowed.has(key))||[...allowed].some(key=>url.searchParams.getAll(key).length>1)||[...url.searchParams.entries()].some(([,value])=>value===""))return json({error:"invalid_usage_parameter"},400);
    let apiKeyId;
    try{apiKeyId=decodeURIComponent(apiKeyUsageMatch[1]);validId(apiKeyId,"apiKeyId");}
    catch{return json({error:"invalid_api_key_id"},400);}
    const parseInteger=(name)=>{
      const raw=url.searchParams.get(name);
      if(raw===null)return undefined;
      if(!/^\\d+$/.test(raw))throw new TypeError(name+" must be an integer");
      const value=Number(raw);
      if(!Number.isSafeInteger(value))throw new TypeError(name+" must be a safe integer");
      return value;
    };
    try{
      const usage=await getApiKeyUsageSummary(db,identity.tenantId,apiKeyId,{since:parseInteger("since"),until:parseInteger("until")});
      return usage?json({usage}):json({error:"api_key_not_found"},404);
    }catch(error){
      if(error instanceof TypeError||error instanceof RangeError)return json({error:"invalid_request",detail:error.message},400);
      return json({error:"usage_unavailable"},503);
    }
  }
  if (url.pathname === "/v1/usage/events") {
    const allowed = new Set(["since", "until", "limit", "after", "eventType", "apiKeyId", "agentId"]);
    const queryKeys = [...url.searchParams.keys()];
    if (queryKeys.some((key) => !allowed.has(key)) ||
        [...allowed].some((key) => url.searchParams.getAll(key).length > 1) ||
        [...url.searchParams.entries()].some(([, value]) => value === "")) {
      return json({ error: "invalid_usage_parameter" }, 400);
    }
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
        apiKeyId: url.searchParams.get("apiKeyId") || "",
        agentId: url.searchParams.get("agentId") || "",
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
