const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CANCELLABLE = new Set(["trialing", "active", "past_due"]);

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

function validId(value, name) {
  if (typeof value !== "string" || !ID.test(value)) {
    throw new TypeError(name + " is invalid");
  }
  return value;
}

function domainError(code) {
  return Object.assign(new Error(code), { code });
}

/**
 * Schedule cancellation at the end of the current billing period.
 * The subscription update and immutable event append are one D1 batch.
 * No provider is contacted here; a verified provider adapter performs the
 * actual remote cancellation and feeds the resulting signed event separately.
 */
export async function scheduleSubscriptionCancellation(
  db,
  { tenantId, subscriptionId, idempotencyKey, now = Math.floor(Date.now() / 1000) },
) {
  validId(tenantId, "tenantId");
  validId(subscriptionId, "subscriptionId");
  validId(idempotencyKey, "idempotencyKey");
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("timestamp is invalid");

  const prior = await db.prepare(
    "SELECT subscription_id,event_type FROM subscription_events WHERE tenant_id=? AND idempotency_key=? LIMIT 1",
  ).bind(tenantId, idempotencyKey).first();

  if (prior) {
    if (prior.subscription_id !== subscriptionId || prior.event_type !== "subscription.cancellation_scheduled") {
      throw domainError("idempotency_conflict");
    }
    return { scheduled: true, replayed: true };
  }

  const current = await db.prepare(
    "SELECT id,status,cancel_at_period_end FROM subscriptions WHERE tenant_id=? AND id=? LIMIT 1",
  ).bind(tenantId, subscriptionId).first();

  if (!current) throw domainError("subscription_not_found");
  if (!CANCELLABLE.has(current.status) || Number(current.cancel_at_period_end) === 1) {
    throw domainError("subscription_not_cancellable");
  }

  const eventId = crypto.randomUUID();
  const results = await db.batch([
    db.prepare(
      "UPDATE subscriptions SET cancel_at_period_end=1,updated_at=? WHERE tenant_id=? AND id=? AND status IN ('trialing','active','past_due') AND cancel_at_period_end=0",
    ).bind(now, tenantId, subscriptionId),
    db.prepare(
      "INSERT INTO subscription_events(id,tenant_id,subscription_id,event_type,from_status,to_status,idempotency_key,occurred_at) SELECT ?,tenant_id,id,'subscription.cancellation_scheduled',status,status,?,? FROM subscriptions WHERE tenant_id=? AND id=? AND cancel_at_period_end=1 AND changes()=1",
    ).bind(eventId, idempotencyKey, now, tenantId, subscriptionId),
  ]);

  if (Number(results?.[0]?.meta?.changes || 0) !== 1 ||
      Number(results?.[1]?.meta?.changes || 0) !== 1) {
    throw domainError("subscription_transition_conflict");
  }

  return { scheduled: true, replayed: false, eventId };
}


export async function listBillingPlans(db) {
  const result = await db.prepare(
    "SELECT plan_code,included_units FROM plan_catalog WHERE active=1 ORDER BY included_units ASC,plan_code ASC"
  ).all();
  return { plans: (result.results || []).map((row) => ({
    code: row.plan_code, includedUnits: Number(row.included_units),
  })) };
}


export async function getSubscriptionById(db, tenantId, subscriptionId) {
  validId(tenantId, "tenantId");
  validId(subscriptionId, "subscriptionId");
  const row = await db.prepare(
    "SELECT s.id,s.plan_code,s.status,s.provider,s.provider_subscription_id,s.current_period_start,s.current_period_end,s.cancel_at_period_end,s.canceled_at,s.created_at,s.updated_at,p.included_units FROM subscriptions s JOIN plan_catalog p ON p.plan_code=s.plan_code WHERE s.tenant_id=? AND s.id=? LIMIT 1"
  ).bind(tenantId, subscriptionId).first();
  if (!row) return null;
  return {
    id: row.id, plan: row.plan_code, status: row.status, provider: row.provider,
    providerSubscriptionId: row.provider_subscription_id, currentPeriodStart: row.current_period_start,
    currentPeriodEnd: row.current_period_end, cancelAtPeriodEnd: Boolean(row.cancel_at_period_end),
    canceledAt: row.canceled_at, includedUnits: Number(row.included_units),
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

export async function listSubscriptionEvents(db,tenantId,subscriptionId,{limit=50,after=""}={}) {
  validId(tenantId,"tenantId");
  validId(subscriptionId,"subscriptionId");
  if(!Number.isInteger(limit)||limit<1||limit>100)throw new RangeError("limit must be 1-100");
  if(after&&(typeof after!=="string"||!ID.test(after)))throw new TypeError("cursor is invalid");
  const subscription=await getSubscriptionById(db,tenantId,subscriptionId);
  if(!subscription)return null;
  let cursor=null;
  if(after){
    cursor=await db.prepare("SELECT id,occurred_at FROM subscription_events WHERE tenant_id=? AND subscription_id=? AND id=? LIMIT 1")
      .bind(tenantId,subscriptionId,after).first();
    if(!cursor)throw new TypeError("cursor is invalid");
  }
  const query=cursor
    ? db.prepare("SELECT id,event_type,from_status,to_status,occurred_at FROM subscription_events WHERE tenant_id=? AND subscription_id=? AND (occurred_at<? OR (occurred_at=? AND id<?)) ORDER BY occurred_at DESC,id DESC LIMIT ?")
      .bind(tenantId,subscriptionId,cursor.occurred_at,cursor.occurred_at,cursor.id,limit+1)
    : db.prepare("SELECT id,event_type,from_status,to_status,occurred_at FROM subscription_events WHERE tenant_id=? AND subscription_id=? ORDER BY occurred_at DESC,id DESC LIMIT ?")
      .bind(tenantId,subscriptionId,limit+1);
  const result=await query.all();
  const rows=result.results||[];
  const items=rows.slice(0,limit).map(row=>({id:row.id,type:row.event_type,fromStatus:row.from_status,toStatus:row.to_status,occurredAt:Number(row.occurred_at)}));
  return {items,nextCursor:rows.length>limit?items.at(-1).id:null};
}

export async function handleSubscriptionLifecycleRequest(request, db, identity) {
  if (!identity?.tenantId) return json({ error: "unauthorized" }, 401);

  const path = new URL(request.url).pathname.replace(/\/$/, "");
  if (path === "/v1/billing/subscriptions/plans") {
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
    if (!(identity.scopes || []).some((scope) => scope === "*" || scope === "billing:read")) return json({ error: "insufficient_scope" }, 403);
    try { return json(await listBillingPlans(db)); }
    catch { return json({ error: "subscription_unavailable" }, 503); }
  }
  const eventsMatch = /^\/v1\/billing\/subscriptions\/([^/]+)\/events$/.exec(path);
  if(eventsMatch){
    if(request.method!=="GET")return json({error:"method_not_allowed"},405);
    if(!(identity.scopes||[]).some(scope=>scope==="*"||scope==="billing:read"))return json({error:"insufficient_scope"},403);
    const url=new URL(request.url),allowed=new Set(["limit","after"]),keys=[...url.searchParams.keys()];
    if(keys.some(key=>!allowed.has(key))||[...allowed].some(key=>url.searchParams.getAll(key).length>1)||[...url.searchParams.entries()].some(([,value])=>value===""))return json({error:"invalid_billing_parameter"},400);
    let subscriptionId;
    try{subscriptionId=decodeURIComponent(eventsMatch[1]);validId(subscriptionId,"subscriptionId");}
    catch{return json({error:"invalid_subscription_id"},400);}
    const rawLimit=url.searchParams.get("limit");
    if(rawLimit!==null&&!/^\\d+$/.test(rawLimit))return json({error:"invalid_limit"},400);
    try{
      const result=await listSubscriptionEvents(db,identity.tenantId,subscriptionId,{limit:rawLimit===null?50:Number(rawLimit),after:url.searchParams.get("after")||""});
      return result?json(result):json({error:"subscription_not_found"},404);
    }catch(error){
      if(error instanceof TypeError||error instanceof RangeError)return json({error:"invalid_request",detail:error.message},400);
      return json({error:"subscription_unavailable"},503);
    }
  }
  const detailMatch = /^\/v1\/billing\/subscriptions\/([^/]+)$/.exec(path);
  if (detailMatch && request.method === "GET") {
    if (!(identity.scopes || []).some((scope) => scope === "*" || scope === "billing:read")) return json({ error: "insufficient_scope" }, 403);
    try {
      const subscription = await getSubscriptionById(db, identity.tenantId, decodeURIComponent(detailMatch[1]));
      return subscription ? json({ subscription }) : json({ error: "subscription_not_found" }, 404);
    } catch (error) {
      if (error instanceof TypeError) return json({ error: "invalid_request", detail: error.message }, 400);
      return json({ error: "subscription_unavailable" }, 503);
    }
  }
  const match = /^\/v1\/billing\/subscriptions\/([^/]+)\/cancel$/.exec(path);
  if (!match) return json({ error: "not_found" }, 404);
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const scopes = identity.scopes || [];
  if (!scopes.includes("*") && !scopes.includes("billing:write")) {
    return json({ error: "insufficient_scope" }, 403);
  }

  let subscriptionId;
  try {
    subscriptionId = decodeURIComponent(match[1]);
    validId(subscriptionId, "subscriptionId");
  } catch {
    return json({ error: "invalid_subscription_id" }, 400);
  }

  try {
    const contentType = request.headers.get("content-type") || "";
    if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
      return json({ error: "content_type_must_be_json" }, 415);
    }
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 4096) {
      return json({ error: "request_too_large" }, 413);
    }
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return json({ error: "invalid_json" }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some((key) => key !== "idempotencyKey")) {
      return json({ error: "invalid_request" }, 400);
    }

    const result = await scheduleSubscriptionCancellation(db, {
      tenantId: identity.tenantId,
      subscriptionId,
      idempotencyKey: body.idempotencyKey,
    });
    return json(result, result.replayed ? 200 : 202);
  } catch (error) {
    if (error instanceof TypeError) return json({ error: "invalid_request", detail: error.message }, 400);
    if (error.code === "subscription_not_found") return json({ error: "subscription_not_found" }, 404);
    if (error.code === "subscription_not_cancellable") return json({ error: "subscription_not_cancellable" }, 409);
    if (error.code === "idempotency_conflict") return json({ error: "idempotency_conflict" }, 409);
    if (error.code === "subscription_transition_conflict") return json({ error: "subscription_transition_conflict" }, 409);
    return json({ error: "subscription_unavailable" }, 503);
  }
}
