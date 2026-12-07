const STATUSES = new Set(["trialing","active","past_due","canceled","expired"]);
const TRANSITIONS = Object.freeze({
  trialing: new Set(["active","past_due","canceled","expired"]),
  active: new Set(["past_due","canceled","expired"]),
  past_due: new Set(["active","canceled","expired"]),
  canceled: new Set(["expired"]),
  expired: new Set(),
});
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
function json(body,status=200){return new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"}});}
function safeMetadata(value){
  if(value==null)return {};
  if(typeof value!=="object"||Array.isArray(value))throw new TypeError("metadata must be an object");
  const text=JSON.stringify(value);
  if(text.length>2048)throw new RangeError("metadata exceeds 2048 characters");
  const parsed=JSON.parse(text);
  const blocked=/secret|token|credential|authorization|api.?key|raw.?body|signature/i;
  const visit=(v)=>{if(!v||typeof v!=="object")return;for(const [k,x] of Object.entries(v)){if(blocked.test(k))throw new TypeError("sensitive metadata field is not allowed");visit(x);}};
  visit(parsed);return parsed;
}
export async function getSubscription(db,tenantId){
  if(typeof tenantId!=="string"||!ID.test(tenantId))throw new TypeError("tenantId is invalid");
  const row=await db.prepare("SELECT id,provider,provider_subscription_id,plan_code,status,current_period_start,current_period_end,cancel_at_period_end,created_at,updated_at FROM subscriptions WHERE tenant_id=? AND status IN ('trialing','active','past_due') ORDER BY created_at DESC,id DESC LIMIT 1").bind(tenantId).first();
  return row?{id:row.id,provider:row.provider,providerSubscriptionId:row.provider_subscription_id,planCode:row.plan_code,status:row.status,currentPeriodStart:Number(row.current_period_start),currentPeriodEnd:Number(row.current_period_end),cancelAtPeriodEnd:Boolean(row.cancel_at_period_end),createdAt:Number(row.created_at),updatedAt:Number(row.updated_at)}:null;
}
export async function transitionSubscription(db,{tenantId,subscriptionId,toStatus,idempotencyKey,metadata={},now=Math.floor(Date.now()/1000)}){
  if(typeof tenantId!=="string"||!ID.test(tenantId)||typeof subscriptionId!=="string"||!ID.test(subscriptionId))throw new TypeError("subscription identity is invalid");
  if(!STATUSES.has(toStatus))throw new TypeError("subscription status is invalid");
  if(typeof idempotencyKey!=="string"||!ID.test(idempotencyKey))throw new TypeError("idempotencyKey is invalid");
  if(!Number.isSafeInteger(now)||now<0)throw new TypeError("timestamp is invalid");
  const safe=safeMetadata(metadata);
  const current=await db.prepare("SELECT status FROM subscriptions WHERE tenant_id=? AND id=? LIMIT 1").bind(tenantId,subscriptionId).first();
  if(!current)throw Object.assign(new Error("subscription_not_found"),{code:"subscription_not_found"});
  const from=current.status;
  if(from===toStatus){
    const existing=await db.prepare("SELECT idempotency_key FROM subscription_events WHERE tenant_id=? AND idempotency_key=? LIMIT 1").bind(tenantId,idempotencyKey).first();
    if(existing)return {changed:false,replayed:true,status:toStatus};
    throw Object.assign(new Error("invalid_subscription_transition"),{code:"invalid_subscription_transition"});
  }
  if(!TRANSITIONS[from]?.has(toStatus))throw Object.assign(new Error("invalid_subscription_transition"),{code:"invalid_subscription_transition"});
  const eventId=crypto.randomUUID();
  const results=await db.batch([
    db.prepare("UPDATE subscriptions SET status=?,cancel_at_period_end=CASE WHEN ?='canceled' THEN 0 ELSE cancel_at_period_end END,updated_at=? WHERE tenant_id=? AND id=? AND status=?")
      .bind(toStatus,toStatus,now,tenantId,subscriptionId,from),
    db.prepare("INSERT INTO subscription_events(id,tenant_id,subscription_id,event_type,from_status,to_status,idempotency_key,metadata_json,occurred_at) SELECT ?,tenant_id,id,'subscription.status_changed',?,?, ?,?,?,? FROM subscriptions WHERE tenant_id=? AND id=? AND status=? AND changes()=1")
      .bind(eventId,from,toStatus,idempotencyKey,JSON.stringify(safe),now,tenantId,subscriptionId,toStatus)
  ]);
  if(Number(results?.[0]?.meta?.changes||0)!==1||Number(results?.[1]?.meta?.changes||0)!==1)throw Object.assign(new Error("subscription_transition_conflict"),{code:"subscription_transition_conflict"});
  return {changed:true,replayed:false,status:toStatus,eventId};
}
export async function scheduleSubscriptionCancellation(db,{tenantId,subscriptionId,idempotencyKey,now=Math.floor(Date.now()/1000)}){
  if(typeof tenantId!=="string"||!ID.test(tenantId)||typeof subscriptionId!=="string"||!ID.test(subscriptionId)||typeof idempotencyKey!=="string"||!ID.test(idempotencyKey))throw new TypeError("subscription cancellation input is invalid");
  const id=crypto.randomUUID();
  const results=await db.batch([
    db.prepare("UPDATE subscriptions SET cancel_at_period_end=1,updated_at=? WHERE tenant_id=? AND id=? AND status IN ('trialing','active','past_due') AND cancel_at_period_end=0").bind(now,tenantId,subscriptionId),
    db.prepare("INSERT INTO subscription_events(id,tenant_id,subscription_id,event_type,from_status,to_status,idempotency_key,metadata_json,occurred_at) SELECT ?,tenant_id,id,'subscription.cancellation_scheduled',status,status,?,'{}',? FROM subscriptions WHERE tenant_id=? AND id=? AND cancel_at_period_end=1 AND changes()=1")
      .bind(id,idempotencyKey,now,tenantId,subscriptionId)
  ]);
  if(Number(results?.[0]?.meta?.changes||0)!==1||Number(results?.[1]?.meta?.changes||0)!==1)throw Object.assign(new Error("subscription_not_cancellable"),{code:"subscription_not_cancellable"});
  return {scheduled:true,eventId:id};
}
export async function handleSubscriptionRequest(request,db,identity){
  if(!identity?.tenantId)return json({error:"unauthorized"},401);
  const path=new URL(request.url).pathname.replace(/\/$/,"");
  const scopes=identity.scopes||[];
  if(path==="/v1/billing/subscription"&&request.method==="GET"){
    if(!scopes.includes("*")&&!scopes.includes("billing:read"))return json({error:"insufficient_scope"},403);
    try{return json({subscription:await getSubscription(db,identity.tenantId)});}catch{return json({error:"subscription_unavailable"},503);}
  }
  const match=/^\/v1\/billing\/subscriptions\/([^/]+)\/cancel$/.exec(path);
  if(match&&request.method==="POST"){
    if(!scopes.includes("*")&&!scopes.includes("billing:write"))return json({error:"insufficient_scope"},403);
    try{
      const body=await request.json();
      const result=await scheduleSubscriptionCancellation(db,{tenantId:identity.tenantId,subscriptionId:decodeURIComponent(match[1]),idempotencyKey:body.idempotencyKey});
      return json(result,202);
    }catch(error){
      if(error instanceof TypeError||error instanceof SyntaxError||error instanceof URIError)return json({error:"invalid_request",detail:error.message},400);
      if(error.code==="subscription_not_cancellable")return json({error:"subscription_not_cancellable"},409);
      return json({error:"subscription_unavailable"},503);
    }
  }
  return json({error:"not_found"},404);
}
