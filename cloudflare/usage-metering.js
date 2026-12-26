const PLAN_LIMITS = Object.freeze({ free: 1000, pro: 100000, business: 1000000 });
const EVENT_TYPES = new Set(["message.accepted", "message.delivered", "task.submitted", "task.completed", "agent.execution"]);
const TASK_LEASE_GUARD_SQL = " AND EXISTS (SELECT 1 FROM a2a_tasks WHERE tenant_id=? AND id=? AND status='working' AND execution_lease_token=? AND execution_lease_generation=? AND execution_lease_until>?)";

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

export async function prepareUsageReservation(db, input, now = Math.floor(Date.now() / 1000), options = {}) {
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
  const taskLease = options?.taskLease ?? null;
  let taskLeaseArgs = [];
  if (taskLease !== null) {
    if (taskLease.tenantId !== tenantId) throw new TypeError("task lease tenant does not match usage tenant");
    validId(taskLease.taskId, "taskId");
    if (typeof taskLease.token !== "string" || !/^[0-9a-f]{32}$/.test(taskLease.token) ||
        !Number.isSafeInteger(taskLease.generation) || taskLease.generation < 1 ||
        !Number.isSafeInteger(taskLease.now) || taskLease.now < 0) throw new TypeError("task lease fence is invalid");
    taskLeaseArgs = [tenantId, taskLease.taskId, taskLease.token, taskLease.generation, taskLease.now];
  }
  const reservationSql = "INSERT INTO usage_events(id,tenant_id,api_key_id,agent_id,event_type,units,request_id,occurred_at) SELECT ?,t.id,?,?,?,?,?,? FROM tenants t WHERE t.id=? AND t.status='active' AND (SELECT COALESCE(SUM(units),0) FROM usage_events WHERE tenant_id=t.id AND occurred_at>=?) + ? <= ? ON CONFLICT(tenant_id,request_id) DO NOTHING";
  const guardedSql = taskLease === null ? reservationSql : reservationSql.replace(" ON CONFLICT(tenant_id,request_id)", TASK_LEASE_GUARD_SQL + " ON CONFLICT(tenant_id,request_id)");
  const statement = db.prepare(guardedSql).bind(id, apiKeyId, agentId, eventType, units, requestId, now, tenantId, periodStart, units, limit, ...taskLeaseArgs);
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

export async function getUsageEvent(db, tenantId, eventId) {
  validId(tenantId, "tenantId");
  validId(eventId, "eventId");
  const row = await db.prepare(
    "SELECT id,event_type,units,agent_id,occurred_at FROM usage_events WHERE tenant_id=? AND id=? LIMIT 1"
  ).bind(tenantId, eventId).first();
  if (!row) return null;
  return {
    id: row.id,
    eventType: row.event_type,
    units: Number(row.units),
    agentId: row.agent_id ?? null,
    occurredAt: Number(row.occurred_at),
  };
}

export async function getAgentUsageSummary(db,tenantId,agentId,{since,until,now=Math.floor(Date.now()/1000)}={}){
  validId(tenantId,"tenantId");
  validId(agentId,"agentId");
  const start=since??monthStart(now);
  const end=until??now+1;
  if(!Number.isSafeInteger(start)||start<0||!Number.isSafeInteger(end)||end<=start||end-start>366*86400)throw new RangeError("usage time range is invalid or exceeds 366 days");
  const row=await db.prepare("SELECT a.id,a.external_id,a.display_name,a.protocol,a.status,COUNT(u.id) AS event_count,COALESCE(SUM(u.units),0) AS used,MIN(u.occurred_at) AS first_event_at,MAX(u.occurred_at) AS last_event_at FROM agents a LEFT JOIN usage_events u ON u.tenant_id=a.tenant_id AND u.agent_id=a.id AND u.occurred_at>=? AND u.occurred_at<? WHERE a.tenant_id=? AND a.id=? GROUP BY a.id,a.external_id,a.display_name,a.protocol,a.status LIMIT 1").bind(start,end,tenantId,agentId).first();
  if(!row)return null;
  return {
    agent:{id:row.id,externalId:row.external_id,name:row.display_name,protocol:row.protocol,status:row.status},
    period:{since:start,until:end},
    usage:{eventCount:Number(row.event_count||0),units:Number(row.used||0),firstEventAt:row.first_event_at??null,lastEventAt:row.last_event_at??null},
  };
}

export async function listAgentUsageEvents(db,tenantId,agentId,{since,until,limit=50,after="",now=Math.floor(Date.now()/1000)}={}){
  validId(tenantId,"tenantId");
  validId(agentId,"agentId");
  const start=since??monthStart(now),end=until??now+1;
  if(!Number.isSafeInteger(start)||start<0||!Number.isSafeInteger(end)||end<=start||end-start>366*86400)throw new RangeError("usage time range is invalid or exceeds 366 days");
  if(!Number.isInteger(limit)||limit<1||limit>100)throw new RangeError("limit must be 1-100");
  if(after&&!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(after))throw new TypeError("cursor is invalid");
  let cursor=null;
  if(after){
    cursor=await db.prepare("SELECT id,occurred_at FROM usage_events WHERE tenant_id=? AND agent_id=? AND occurred_at>=? AND occurred_at<? AND id=? LIMIT 1").bind(tenantId,agentId,start,end,after).first();
    if(!cursor)throw new TypeError("cursor is invalid for this Agent and time window");
  }
  const sql=cursor
    ?"SELECT id,event_type,units,agent_id,api_key_id,occurred_at FROM usage_events WHERE tenant_id=? AND agent_id=? AND occurred_at>=? AND occurred_at<? AND (occurred_at>? OR (occurred_at=? AND id>?)) ORDER BY occurred_at ASC,id ASC LIMIT ?"
    :"SELECT id,event_type,units,agent_id,api_key_id,occurred_at FROM usage_events WHERE tenant_id=? AND agent_id=? AND occurred_at>=? AND occurred_at<? ORDER BY occurred_at ASC,id ASC LIMIT ?";
  const args=[tenantId,agentId,start,end];
  if(cursor)args.push(cursor.occurred_at,cursor.occurred_at,cursor.id);
  args.push(limit+1);
  const result=await db.prepare(sql).bind(...args).all();
  const rows=result.results||[];
  const items=rows.slice(0,limit).map(row=>({id:row.id,eventType:row.event_type,units:Number(row.units),agentId:row.agent_id??null,apiKeyId:row.api_key_id??null,occurredAt:Number(row.occurred_at)}));
  return {items,nextCursor:rows.length>limit?items.at(-1).id:null,period:{since:start,until:end}};
}

export async function getAgentUsageEvent(db, tenantId, agentId, eventId) {
  validId(tenantId, "tenantId");
  validId(agentId, "agentId");
  validId(eventId, "eventId");
  const row = await db.prepare(
    "SELECT u.id,u.event_type,u.units,u.agent_id,u.occurred_at FROM agents a INNER JOIN usage_events u ON u.tenant_id=a.tenant_id AND u.agent_id=a.id WHERE a.tenant_id=? AND a.id=? AND u.id=? LIMIT 1"
  ).bind(tenantId, agentId, eventId).first();
  if (!row) return null;
  return { id: row.id, eventType: row.event_type, units: Number(row.units), agentId: row.agent_id, occurredAt: Number(row.occurred_at) };
}

export async function handleAgentUsageEventDetailRequest(request, db, identity, agentId, eventId) {
  if (!identity?.tenantId) return json({ error: "unauthorized" }, 401);
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  const scopes = identity.scopes || [];
  if (!scopes.includes("*") && (!scopes.includes("agents:read") || !scopes.includes("usage:read"))) return json({ error: "insufficient_scope" }, 403);
  let agent, id;
  try { agent = decodeURIComponent(agentId); id = decodeURIComponent(eventId); validId(agent, "agentId"); validId(id, "eventId"); }
  catch { return json({ error: "invalid_usage_event_id" }, 400); }
  if (new URL(request.url).search) return json({ error: "invalid_usage_parameter" }, 400);
  try {
    const event = await getAgentUsageEvent(db, identity.tenantId, agent, id);
    return event ? json({ event }) : json({ error: "usage_event_not_found" }, 404);
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return json({ error: "invalid_request", detail: error.message }, 400);
    return json({ error: "usage_unavailable" }, 503);
  }
}


export async function handleAgentUsageEventsRequest(request,db,identity,agentId){
  if(!identity?.tenantId)return json({error:"unauthorized"},401);
  if(request.method!=="GET")return json({error:"method_not_allowed"},405);
  const scopes=identity.scopes||[];
  if(!scopes.includes("*")&&(!scopes.includes("agents:read")||!scopes.includes("usage:read")))return json({error:"insufficient_scope"},403);
  let id;
  try{id=decodeURIComponent(agentId);validId(id,"agentId");}
  catch{return json({error:"invalid_agent_id"},400);}
  const url=new URL(request.url);
  const allowed=new Set(["since","until","limit","after"]);
  const keys=[...url.searchParams.keys()];
  if(keys.some(key=>!allowed.has(key))||[...allowed].some(key=>url.searchParams.getAll(key).length>1)||[...url.searchParams.entries()].some(([,value])=>value===""))return json({error:"invalid_usage_parameter"},400);
  const parse=(name)=>{
    const raw=url.searchParams.get(name);
    if(raw===null)return undefined;
    if(!/^\d+$/.test(raw))throw new TypeError(name+" must be an integer");
    const value=Number(raw);
    if(!Number.isSafeInteger(value))throw new TypeError(name+" must be a safe integer");
    return value;
  };
  try{
    return json(await listAgentUsageEvents(db,identity.tenantId,id,{since:parse("since"),until:parse("until"),limit:parse("limit"),after:url.searchParams.get("after")||""}));
  }catch(error){
    if(error instanceof TypeError||error instanceof RangeError)return json({error:"invalid_request",detail:error.message},400);
    return json({error:"usage_unavailable"},503);
  }
}

export async function handleAgentUsageRequest(request,db,identity,agentId){
  if(!identity?.tenantId)return json({error:"unauthorized"},401);
  if(request.method!=="GET")return json({error:"method_not_allowed"},405);
  const scopes=identity.scopes||[];
  if(!scopes.includes("*")&&(!scopes.includes("agents:read")||!scopes.includes("usage:read")))return json({error:"insufficient_scope"},403);
  let id;
  try{id=decodeURIComponent(agentId);validId(id,"agentId");}
  catch{return json({error:"invalid_agent_id"},400);}
  const url=new URL(request.url);
  const allowed=new Set(["since","until"]);
  const keys=[...url.searchParams.keys()];
  if(keys.some(key=>!allowed.has(key))||[...allowed].some(key=>url.searchParams.getAll(key).length>1)||[...url.searchParams.entries()].some(([,value])=>value===""))return json({error:"invalid_usage_parameter"},400);
  const parse=(name)=>{
    const raw=url.searchParams.get(name);
    if(raw===null)return undefined;
    if(!/^\d+$/.test(raw))throw new TypeError(name+" must be an integer");
    const value=Number(raw);
    if(!Number.isSafeInteger(value))throw new TypeError(name+" must be a safe integer");
    return value;
  };
  try{
    const summary=await getAgentUsageSummary(db,identity.tenantId,id,{since:parse("since"),until:parse("until")});
    return summary?json(summary):json({error:"agent_not_found"},404);
  }catch(error){
    if(error instanceof TypeError||error instanceof RangeError)return json({error:"invalid_request",detail:error.message},400);
    return json({error:"usage_unavailable"},503);
  }
}


export async function getUsageDailySeries(db, tenantId, { since, until, eventType = "" } = {}, now = Math.floor(Date.now() / 1000)) {
  validId(tenantId, "tenantId");
  const start = since ?? monthStart(now);
  const end = until ?? now + 1;
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(end) || end <= start) {
    throw new RangeError("usage time range is invalid");
  }
  if (end - start > 366 * 86400) throw new RangeError("usage daily range cannot exceed 366 days");
  if (eventType && !EVENT_TYPES.has(eventType)) throw new TypeError("eventType is unsupported");
  const result = await db.prepare(
    "SELECT strftime('%Y-%m-%d', occurred_at, 'unixepoch') AS day, COUNT(*) AS event_count, COALESCE(SUM(units),0) AS units FROM usage_events WHERE tenant_id=? AND occurred_at>=? AND occurred_at<? AND (?='' OR event_type=?) GROUP BY day ORDER BY day ASC"
  ).bind(tenantId, start, end, eventType, eventType).all();
  return {
    period: { since: start, until: end },
    days: (result.results || []).map((row) => ({
      date: row.day,
      eventCount: Number(row.event_count || 0),
      units: Number(row.units || 0),
    })),
  };
}


export async function getAgentUsageDailySeries(db, tenantId, agentId, { since, until, eventType = "" } = {}, now = Math.floor(Date.now() / 1000)) {
  validId(tenantId, "tenantId");
  validId(agentId, "agentId");
  const start = since ?? monthStart(now);
  const end = until ?? now + 1;
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(end) || end <= start) throw new RangeError("usage time range is invalid");
  if (end - start > 366 * 86400) throw new RangeError("usage daily range cannot exceed 366 days");
  if (eventType && !EVENT_TYPES.has(eventType)) throw new TypeError("eventType is unsupported");
  const result = await db.prepare(
    "SELECT strftime('%Y-%m-%d', u.occurred_at, 'unixepoch') AS day, COUNT(*) AS event_count, COALESCE(SUM(u.units),0) AS units FROM usage_events u INNER JOIN agents a ON a.id=u.agent_id AND a.tenant_id=u.tenant_id WHERE u.tenant_id=? AND u.agent_id=? AND u.occurred_at>=? AND u.occurred_at<? AND (?='' OR u.event_type=?) GROUP BY day ORDER BY day ASC"
  ).bind(tenantId, agentId, start, end, eventType, eventType).all();
  return { agentId, period: { since: start, until: end }, days: (result.results || []).map((row) => ({ date: row.day, eventCount: Number(row.event_count || 0), units: Number(row.units || 0) })) };
}

export async function handleAgentUsageDailyRequest(request, db, identity, agentId) {
  if (!identity?.tenantId) return json({ error: "unauthorized" }, 401);
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  const scopes = identity.scopes || [];
  if (!scopes.includes("*") && (!scopes.includes("agents:read") || !scopes.includes("usage:read"))) return json({ error: "insufficient_scope" }, 403);
  let id;
  try { id = decodeURIComponent(agentId); validId(id, "agentId"); } catch { return json({ error: "invalid_agent_id" }, 400); }
  const url = new URL(request.url);
  const allowed = new Set(["since", "until", "eventType"]);
  const keys = [...url.searchParams.keys()];
  if (keys.some((key) => !allowed.has(key)) || [...allowed].some((key) => url.searchParams.getAll(key).length > 1) || [...url.searchParams.entries()].some(([, value]) => value === "")) return json({ error: "invalid_usage_parameter" }, 400);
  const parse = (name) => { const raw = url.searchParams.get(name); if (raw === null) return undefined; if (!/^\d+$/.test(raw)) throw new TypeError(name + " must be an integer"); const value = Number(raw); if (!Number.isSafeInteger(value)) throw new TypeError(name + " must be a safe integer"); return value; };
  try { return json(await getAgentUsageDailySeries(db, identity.tenantId, id, { since: parse("since"), until: parse("until"), eventType: url.searchParams.get("eventType") || "" })); }
  catch (error) { if (error instanceof TypeError || error instanceof RangeError) return json({ error: "invalid_request", detail: error.message }, 400); return json({ error: "usage_unavailable" }, 503); }
}



function validateUsageAnalyticsRange(tenantId,{since,until,eventType}={},maxDays=366) {
  validId(tenantId,"tenantId");
  if(!Number.isSafeInteger(since)||since<0||!Number.isSafeInteger(until)||until<=since) throw new RangeError("usage analytics time range is invalid");
  if(until-since>maxDays*86400) throw new RangeError("usage analytics range exceeds "+maxDays+" days");
  if(eventType!==undefined&&eventType!==""&&!EVENT_TYPES.has(eventType)) throw new TypeError("eventType is unsupported");
}
export async function getUsageDailySummary(db,tenantId,{since,until,eventType=""}={}) {
  validateUsageAnalyticsRange(tenantId,{since,until,eventType});
  const result=await db.prepare("SELECT strftime('%Y-%m-%d',occurred_at,'unixepoch') AS day,event_type,COUNT(*) AS event_count,COALESCE(SUM(units),0) AS units FROM usage_events WHERE tenant_id=? AND occurred_at>=? AND occurred_at<? AND (?='' OR event_type=?) GROUP BY day,event_type ORDER BY day ASC,event_type ASC").bind(tenantId,since,until,eventType,eventType).all();
  return {period:{since,until},days:(result.results||[]).map(row=>({day:row.day,eventType:row.event_type,eventCount:Number(row.event_count||0),units:Number(row.units||0)}))};
}
export async function getUsageEventTypeSummary(db,tenantId,{since,until}={}) {
  validateUsageAnalyticsRange(tenantId,{since,until});
  const result=await db.prepare("SELECT event_type,COUNT(*) AS event_count,COALESCE(SUM(units),0) AS units,MIN(occurred_at) AS first_event_at,MAX(occurred_at) AS last_event_at FROM usage_events WHERE tenant_id=? AND occurred_at>=? AND occurred_at<? GROUP BY event_type ORDER BY event_type ASC").bind(tenantId,since,until).all();
  return {period:{since,until},groups:(result.results||[]).map(row=>({eventType:row.event_type,eventCount:Number(row.event_count||0),units:Number(row.units||0),firstEventAt:row.first_event_at,lastEventAt:row.last_event_at}))};
}
export async function getUsageHourlySummary(db,tenantId,{since,until,eventType=""}={}) {
  validateUsageAnalyticsRange(tenantId,{since,until,eventType},31);
  const result=await db.prepare("SELECT strftime('%Y-%m-%dT%H:00:00Z',occurred_at,'unixepoch') AS hour,event_type,COUNT(*) AS event_count,COALESCE(SUM(units),0) AS units FROM usage_events WHERE tenant_id=? AND occurred_at>=? AND occurred_at<? AND (?='' OR event_type=?) GROUP BY hour,event_type ORDER BY hour ASC,event_type ASC").bind(tenantId,since,until,eventType,eventType).all();
  return {period:{since,until},hours:(result.results||[]).map(row=>({hour:row.hour,eventType:row.event_type,eventCount:Number(row.event_count||0),units:Number(row.units||0)}))};
}
export async function getUsageAgentSummary(db,tenantId,{since,until,eventType="",limit=20}={}) {
  validateUsageAnalyticsRange(tenantId,{since,until,eventType});
  if(!Number.isInteger(limit)||limit<1||limit>50) throw new RangeError("limit must be between 1 and 50");
  const result=await db.prepare("SELECT a.id AS agent_id,a.display_name,a.protocol,COUNT(u.id) AS event_count,COALESCE(SUM(u.units),0) AS units,MIN(u.occurred_at) AS first_event_at,MAX(u.occurred_at) AS last_event_at FROM agents a INNER JOIN usage_events u ON u.tenant_id=a.tenant_id AND u.agent_id=a.id WHERE a.tenant_id=? AND u.occurred_at>=? AND u.occurred_at<? AND (?='' OR u.event_type=?) GROUP BY a.id,a.display_name,a.protocol ORDER BY units DESC,a.id ASC LIMIT ?").bind(tenantId,since,until,eventType,eventType,limit).all();
  return {period:{since,until},items:(result.results||[]).map(row=>({agentId:row.agent_id,name:row.display_name,protocol:row.protocol,eventCount:Number(row.event_count||0),units:Number(row.units||0),firstEventAt:row.first_event_at,lastEventAt:row.last_event_at}))};
}
export async function getUsageApiKeySummary(db,tenantId,{since,until,eventType="",limit=20}={}) {
  validateUsageAnalyticsRange(tenantId,{since,until,eventType});
  if(!Number.isInteger(limit)||limit<1||limit>50) throw new RangeError("limit must be between 1 and 50");
  const result=await db.prepare("SELECT k.id AS api_key_id,k.label,k.key_prefix,k.status,COUNT(u.id) AS event_count,COALESCE(SUM(u.units),0) AS units,MIN(u.occurred_at) AS first_event_at,MAX(u.occurred_at) AS last_event_at FROM api_keys k INNER JOIN usage_events u ON u.tenant_id=k.tenant_id AND u.api_key_id=k.id WHERE k.tenant_id=? AND u.occurred_at>=? AND u.occurred_at<? AND (?='' OR u.event_type=?) GROUP BY k.id,k.label,k.key_prefix,k.status ORDER BY units DESC,k.id ASC LIMIT ?").bind(tenantId,since,until,eventType,eventType,limit).all();
  return {period:{since,until},items:(result.results||[]).map(row=>({apiKeyId:row.api_key_id,label:row.label,keyPrefix:row.key_prefix,status:row.status,eventCount:Number(row.event_count||0),units:Number(row.units||0),firstEventAt:row.first_event_at,lastEventAt:row.last_event_at}))};
}

export async function getApiKeyUsageDailySeries(db, tenantId, apiKeyId, { since, until, eventType = "" } = {}, now = Math.floor(Date.now() / 1000)) {
  validId(tenantId, "tenantId");
  validId(apiKeyId, "apiKeyId");
  const start = since ?? monthStart(now);
  const end = until ?? now + 1;
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(end) || end <= start) throw new RangeError("usage time range is invalid");
  if (end - start > 366 * 86400) throw new RangeError("usage daily range cannot exceed 366 days");
  if (eventType && !EVENT_TYPES.has(eventType)) throw new TypeError("eventType is unsupported");
  const result = await db.prepare(
    "SELECT strftime('%Y-%m-%d', u.occurred_at, 'unixepoch') AS day, COUNT(*) AS event_count, COALESCE(SUM(u.units),0) AS units FROM api_keys k INNER JOIN usage_events u ON u.tenant_id=k.tenant_id AND u.api_key_id=k.id WHERE k.tenant_id=? AND k.id=? AND u.occurred_at>=? AND u.occurred_at<? AND (?='' OR u.event_type=?) GROUP BY day ORDER BY day ASC"
  ).bind(tenantId, apiKeyId, start, end, eventType, eventType).all();
  return { apiKeyId, period: { since: start, until: end }, days: (result.results || []).map((row) => ({ date: row.day, eventCount: Number(row.event_count || 0), units: Number(row.units || 0) })) };
}

export async function getApiKeyUsageSummary(db, tenantId, apiKeyId, { since, until, now = Math.floor(Date.now() / 1000) } = {}) {
  validId(tenantId, "tenantId");
  validId(apiKeyId, "apiKeyId");
  const start = since ?? monthStart(now);
  const end = until ?? now + 1;
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(end) || end <= start) throw new RangeError("usage time range is invalid");
  if (end - start > 366 * 86400) throw new RangeError("usage summary range cannot exceed 366 days");
  const row = await db.prepare(
    "SELECT k.id,COUNT(u.id) AS event_count,COALESCE(SUM(u.units),0) AS units,MIN(u.occurred_at) AS first_event_at,MAX(u.occurred_at) AS last_event_at FROM api_keys k LEFT JOIN usage_events u ON u.tenant_id=k.tenant_id AND u.api_key_id=k.id AND u.occurred_at>=? AND u.occurred_at<? WHERE k.tenant_id=? AND k.id=? GROUP BY k.id LIMIT 1"
  ).bind(start, end, tenantId, apiKeyId).first();
  if (!row) return null;
  const result = await db.prepare(
    "SELECT u.event_type,COUNT(*) AS event_count,COALESCE(SUM(u.units),0) AS units FROM api_keys k INNER JOIN usage_events u ON u.tenant_id=k.tenant_id AND u.api_key_id=k.id WHERE k.tenant_id=? AND k.id=? AND u.occurred_at>=? AND u.occurred_at<? GROUP BY u.event_type ORDER BY u.event_type ASC"
  ).bind(tenantId, apiKeyId, start, end).all();
  return {
    apiKeyId,
    period: { since: start, until: end },
    usage: { eventCount: Number(row.event_count || 0), units: Number(row.units || 0), firstEventAt: row.first_event_at ?? null, lastEventAt: row.last_event_at ?? null },
    byEventType: (result.results || []).map((item) => ({ eventType: item.event_type, eventCount: Number(item.event_count || 0), units: Number(item.units || 0) })),
  };
}

export async function listApiKeyUsageEvents(db, tenantId, apiKeyId, options = {}, now = Math.floor(Date.now() / 1000)) {
  validId(tenantId, "tenantId");
  validId(apiKeyId, "apiKeyId");
  const since = options.since ?? monthStart(now);
  const until = options.until ?? now + 1;
  const limit = options.limit ?? 50;
  const after = options.after ?? "";
  const eventType = options.eventType ?? "";
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(until) || until <= since) throw new RangeError("usage event time range is invalid");
  if (until - since > 366 * 24 * 60 * 60) throw new RangeError("usage event range cannot exceed 366 days");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError("limit must be between 1 and 100");
  if (after && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(after)) throw new TypeError("after cursor is invalid");
  if (eventType && !EVENT_TYPES.has(eventType)) throw new TypeError("eventType is unsupported");
  const key = await db.prepare("SELECT id FROM api_keys WHERE tenant_id=? AND id=? LIMIT 1").bind(tenantId, apiKeyId).first();
  if (!key) return null;
  let cursor = null;
  if (after) {
    cursor = await db.prepare("SELECT u.id,u.occurred_at FROM api_keys k INNER JOIN usage_events u ON u.tenant_id=k.tenant_id AND u.api_key_id=k.id WHERE k.tenant_id=? AND k.id=? AND u.occurred_at>=? AND u.occurred_at<? AND u.id=? LIMIT 1").bind(tenantId, apiKeyId, since, until, after).first();
    if (!cursor) throw new TypeError("cursor is invalid for this API key and time window");
  }
  const sql = cursor
    ? "SELECT u.id,u.event_type,u.units,u.agent_id,u.occurred_at FROM api_keys k INNER JOIN usage_events u ON u.tenant_id=k.tenant_id AND u.api_key_id=k.id WHERE k.tenant_id=? AND k.id=? AND u.occurred_at>=? AND u.occurred_at<? AND (u.occurred_at>? OR (u.occurred_at=? AND u.id>?)) AND (?='' OR u.event_type=?) ORDER BY u.occurred_at ASC,u.id ASC LIMIT ?"
    : "SELECT u.id,u.event_type,u.units,u.agent_id,u.occurred_at FROM api_keys k INNER JOIN usage_events u ON u.tenant_id=k.tenant_id AND u.api_key_id=k.id WHERE k.tenant_id=? AND k.id=? AND u.occurred_at>=? AND u.occurred_at<? AND (?='' OR u.event_type=?) ORDER BY u.occurred_at ASC,u.id ASC LIMIT ?";
  const args = [tenantId, apiKeyId, since, until];
  if (cursor) args.push(cursor.occurred_at, cursor.occurred_at, cursor.id);
  args.push(eventType, eventType, limit + 1);
  const result = await db.prepare(sql).bind(...args).all();
  const rows = result.results || [];
  const items = rows.slice(0, limit).map(row => ({ id: row.id, eventType: row.event_type, units: Number(row.units), agentId: row.agent_id ?? null, occurredAt: Number(row.occurred_at) }));
  return { items, nextCursor: rows.length > limit ? items.at(-1).id : null, period: { since, until } };
}

export async function getApiKeyUsageEvent(db, tenantId, apiKeyId, eventId) {
  validId(tenantId, "tenantId");
  validId(apiKeyId, "apiKeyId");
  validId(eventId, "eventId");
  const row = await db.prepare(
    "SELECT u.id,u.event_type,u.units,u.agent_id,u.occurred_at FROM api_keys k INNER JOIN usage_events u ON u.tenant_id=k.tenant_id AND u.api_key_id=k.id WHERE k.tenant_id=? AND k.id=? AND u.id=? LIMIT 1"
  ).bind(tenantId, apiKeyId, eventId).first();
  if (!row) return null;
  return { id: row.id, eventType: row.event_type, units: Number(row.units), agentId: row.agent_id ?? null, occurredAt: Number(row.occurred_at) };
}

export async function handleApiKeyUsageEventDetailRequest(request, db, identity, apiKeyId, eventId) {
  if (!identity?.tenantId) return json({ error: "unauthorized" }, 401);
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  const scopes = identity.scopes || [];
  if (!scopes.includes("*") && (!scopes.includes("keys:read") || !scopes.includes("usage:read"))) return json({ error: "insufficient_scope" }, 403);
  let keyId, usageEventId;
  try {
    keyId = decodeURIComponent(apiKeyId);
    usageEventId = decodeURIComponent(eventId);
    validId(keyId, "apiKeyId");
    validId(usageEventId, "eventId");
  } catch { return json({ error: "invalid_usage_event_id" }, 400); }
  if (new URL(request.url).search) return json({ error: "invalid_usage_parameter" }, 400);
  try {
    const event = await getApiKeyUsageEvent(db, identity.tenantId, keyId, usageEventId);
    return event ? json({ event }) : json({ error: "usage_event_not_found" }, 404);
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return json({ error: "invalid_request", detail: error.message }, 400);
    return json({ error: "usage_unavailable" }, 503);
  }
}

export async function handleApiKeyUsageEventsRequest(request, db, identity, apiKeyId) {
  if (!identity?.tenantId) return json({ error: "unauthorized" }, 401);
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  const scopes = identity.scopes || [];
  if (!scopes.includes("*") && (!scopes.includes("keys:read") || !scopes.includes("usage:read"))) return json({ error: "insufficient_scope" }, 403);
  let id;
  try { id = decodeURIComponent(apiKeyId); validId(id, "apiKeyId"); } catch { return json({ error: "invalid_api_key_id" }, 400); }
  const url = new URL(request.url);
  const allowed = new Set(["since", "until", "limit", "after", "eventType"]);
  const keys = [...url.searchParams.keys()];
  if (keys.some(key => !allowed.has(key)) || [...allowed].some(key => url.searchParams.getAll(key).length > 1) || [...url.searchParams.entries()].some(([, value]) => value === "")) return json({ error: "invalid_usage_parameter" }, 400);
  const parse = name => {
    const raw = url.searchParams.get(name);
    if (raw === null) return undefined;
    if (!/^\d+$/.test(raw)) throw new TypeError(name + " must be an integer");
    const value = Number(raw);
    if (!Number.isSafeInteger(value)) throw new TypeError(name + " must be a safe integer");
    return value;
  };
  try {
    const result = await listApiKeyUsageEvents(db, identity.tenantId, id, { since: parse("since"), until: parse("until"), limit: parse("limit"), after: url.searchParams.get("after") || "", eventType: url.searchParams.get("eventType") || "" });
    return result ? json(result) : json({ error: "api_key_not_found" }, 404);
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return json({ error: "invalid_request", detail: error.message }, 400);
    return json({ error: "usage_unavailable" }, 503);
  }
}

export async function handleApiKeyUsageSummaryRequest(request, db, identity, apiKeyId) {
  if (!identity?.tenantId) return json({ error: "unauthorized" }, 401);
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  const scopes = identity.scopes || [];
  if (!scopes.includes("*") && (!scopes.includes("keys:read") || !scopes.includes("usage:read"))) return json({ error: "insufficient_scope" }, 403);
  let id;
  try { id = decodeURIComponent(apiKeyId); validId(id, "apiKeyId"); }
  catch { return json({ error: "invalid_api_key_id" }, 400); }
  const url = new URL(request.url);
  const allowed = new Set(["since", "until"]);
  const keys = [...url.searchParams.keys()];
  if (keys.some((key) => !allowed.has(key)) || [...allowed].some((key) => url.searchParams.getAll(key).length > 1) ||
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
    const summary = await getApiKeyUsageSummary(db, identity.tenantId, id, { since: parse("since"), until: parse("until") });
    return summary ? json(summary) : json({ error: "api_key_not_found" }, 404);
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return json({ error: "invalid_request", detail: error.message }, 400);
    return json({ error: "usage_unavailable" }, 503);
  }
}

export async function handleApiKeyUsageDailyRequest(request, db, identity, apiKeyId) {
  if (!identity?.tenantId) return json({ error: "unauthorized" }, 401);
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  const scopes = identity.scopes || [];
  if (!scopes.includes("*") && (!scopes.includes("keys:read") || !scopes.includes("usage:read"))) return json({ error: "insufficient_scope" }, 403);
  let id;
  try { id = decodeURIComponent(apiKeyId); validId(id, "apiKeyId"); } catch { return json({ error: "invalid_api_key_id" }, 400); }
  const url = new URL(request.url);
  const allowed = new Set(["since", "until", "eventType"]);
  const keys = [...url.searchParams.keys()];
  if (keys.some((key) => !allowed.has(key)) || [...allowed].some((key) => url.searchParams.getAll(key).length > 1) || [...url.searchParams.entries()].some(([, value]) => value === "")) return json({ error: "invalid_usage_parameter" }, 400);
  const parse = (name) => { const raw = url.searchParams.get(name); if (raw === null) return undefined; if (!/^\d+$/.test(raw)) throw new TypeError(name + " must be an integer"); const value = Number(raw); if (!Number.isSafeInteger(value)) throw new TypeError(name + " must be a safe integer"); return value; };
  try { return json(await getApiKeyUsageDailySeries(db, identity.tenantId, id, { since: parse("since"), until: parse("until"), eventType: url.searchParams.get("eventType") || "" })); }
  catch (error) { if (error instanceof TypeError || error instanceof RangeError) return json({ error: "invalid_request", detail: error.message }, 400); return json({ error: "usage_unavailable" }, 503); }
}

export async function handleUsageRequest(request, db, identity) {
  if (!identity?.tenantId) return json({ error: "unauthorized" }, 401);
  const url = new URL(request.url);
  if (request.method !== "GET" || !["/v1/usage", "/v1/usage/events", "/v1/usage/daily"].includes(url.pathname)) {
    return json({ error: "not_found" }, 404);
  }
  if (!(identity.scopes || []).some((s) => s === "*" || s === "usage:read")) return json({ error: "insufficient_scope" }, 403);
  if (url.pathname === "/v1/usage/daily") {
    const allowed = new Set(["since", "until", "eventType"]);
    const keys = [...url.searchParams.keys()];
    if (keys.some((key) => !allowed.has(key)) || [...allowed].some((key) => url.searchParams.getAll(key).length > 1) || [...url.searchParams.entries()].some(([, value]) => value === "")) return json({ error: "invalid_usage_parameter" }, 400);
    const parseInteger = (name) => { const raw = url.searchParams.get(name); if (raw === null) return undefined; if (!/^\d+$/.test(raw)) throw new TypeError(name + " must be an integer"); const value = Number(raw); if (!Number.isSafeInteger(value)) throw new TypeError(name + " must be a safe integer"); return value; };
    try { return json(await getUsageDailySeries(db, identity.tenantId, { since: parseInteger("since"), until: parseInteger("until"), eventType: url.searchParams.get("eventType") || "" })); }
    catch (error) { if (error instanceof TypeError || error instanceof RangeError) return json({ error: "invalid_request", detail: error.message }, 400); return json({ error: "usage_unavailable" }, 503); }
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
