const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CANCELLABLE = new Set(["incomplete","trialing","active","past_due","unpaid"]);
function json(body,status=200){return new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"}});}
function valid(value,name){if(typeof value!=="string"||!ID.test(value))throw new TypeError(name+" is invalid");return value;}

export async function scheduleSubscriptionCancellation(db,{tenantId,subscriptionId,idempotencyKey,now=Math.floor(Date.now()/1000)}){
  valid(tenantId,"tenantId");valid(subscriptionId,"subscriptionId");valid(idempotencyKey,"idempotencyKey");
  if(!Number.isSafeInteger(now)||now<0)throw new TypeError("timestamp is invalid");
  const prior=await db.prepare("SELECT subscription_id,event_type,status FROM subscription_lifecycle_events WHERE tenant_id=? AND idempotency_key=? LIMIT 1").bind(tenantId,idempotencyKey).first();
  if(prior){
    if(prior.subscription_id!==subscriptionId||prior.event_type!=="subscription.cancellation_scheduled"){
      const error=new Error("idempotency key was used for a different operation");error.code="idempotency_conflict";throw error;
    }
    if(prior.status==="applied")return {scheduled:true,replayed:true};
    const error=new Error(prior.status==="rejected"?"previous cancellation attempt was rejected":"cancellation request is already processing");
    error.code=prior.status==="rejected"?"subscription_transition_conflict":"idempotency_in_progress";throw error;
  }
  const current=await db.prepare("SELECT status,cancel_at_period_end FROM subscriptions WHERE tenant_id=? AND id=? LIMIT 1").bind(tenantId,subscriptionId).first();
  if(!current){const error=new Error("subscription not found");error.code="subscription_not_found";throw error;}
  if(!CANCELLABLE.has(current.status)||Number(current.cancel_at_period_end)===1){
    const error=new Error("subscription is not cancellable");error.code="subscription_not_cancellable";throw error;
  }
  const eventId=crypto.randomUUID();
  let results;
  try{
    results=await db.batch([
      db.prepare("INSERT INTO subscription_lifecycle_events(id,tenant_id,subscription_id,event_type,from_status,to_status,idempotency_key,metadata_json,status,occurred_at) SELECT ?,tenant_id,id,'subscription.cancellation_scheduled',status,status,?,'{}','pending',? FROM subscriptions WHERE tenant_id=? AND id=? AND status IN ('incomplete','trialing','active','past_due','unpaid') AND cancel_at_period_end=0 ON CONFLICT(tenant_id,idempotency_key) DO NOTHING")
        .bind(eventId,idempotencyKey,now,tenantId,subscriptionId),
      db.prepare("UPDATE subscriptions SET cancel_at_period_end=1,updated_at=? WHERE tenant_id=? AND id=? AND status IN ('incomplete','trialing','active','past_due','unpaid') AND cancel_at_period_end=0 AND changes()=1")
        .bind(now,tenantId,subscriptionId),
      db.prepare("UPDATE subscription_lifecycle_events SET status='applied' WHERE tenant_id=? AND idempotency_key=? AND status='pending' AND changes()=1")
        .bind(tenantId,idempotencyKey)
    ]);
  }catch(error){
    const raced=await db.prepare("SELECT subscription_id,event_type,status FROM subscription_lifecycle_events WHERE tenant_id=? AND idempotency_key=? LIMIT 1").bind(tenantId,idempotencyKey).first();
    if(raced&&raced.subscription_id===subscriptionId&&raced.event_type==="subscription.cancellation_scheduled"&&raced.status==="applied")return {scheduled:true,replayed:true};
    throw error;
  }
  const inserted=Number(results?.[0]?.meta?.changes||0),updated=Number(results?.[1]?.meta?.changes||0),applied=Number(results?.[2]?.meta?.changes||0);
  if(inserted===0){
    const raced=await db.prepare("SELECT subscription_id,event_type,status FROM subscription_lifecycle_events WHERE tenant_id=? AND idempotency_key=? LIMIT 1").bind(tenantId,idempotencyKey).first();
    if(raced&&raced.subscription_id===subscriptionId&&raced.event_type==="subscription.cancellation_scheduled"&&raced.status==="applied")return {scheduled:true,replayed:true};
    const error=new Error("idempotency key is already in use");error.code="idempotency_conflict";throw error;
  }
  if(updated!==1||applied!==1){
    await db.prepare("UPDATE subscription_lifecycle_events SET status='rejected',rejection_code='subscription_state_changed' WHERE tenant_id=? AND idempotency_key=? AND status='pending'").bind(tenantId,idempotencyKey).run();
    const error=new Error("subscription cancellation changed concurrently");error.code="subscription_transition_conflict";throw error;
  }
  return {scheduled:true,replayed:false,eventId};
}

export async function listSubscriptionLifecycleEvents(db,{tenantId,subscriptionId,limit=50,after=""}){
  valid(tenantId,"tenantId");valid(subscriptionId,"subscriptionId");
  if(!Number.isInteger(limit)||limit<1||limit>100)throw new RangeError("limit must be 1-100");
  if(after&&!ID.test(after))throw new TypeError("cursor is invalid");
  const result=await db.prepare("SELECT id,event_type,from_status,to_status,idempotency_key,metadata_json,occurred_at FROM subscription_lifecycle_events WHERE tenant_id=? AND subscription_id=? AND status='applied' AND id>? ORDER BY id ASC LIMIT ?")
    .bind(tenantId,subscriptionId,after,limit+1).all();
  const rows=result.results||[];
  return {items:rows.slice(0,limit).map(row=>({id:row.id,eventType:row.event_type,fromStatus:row.from_status,toStatus:row.to_status,idempotencyKey:row.idempotency_key,metadata:JSON.parse(row.metadata_json||"{}"),occurredAt:Number(row.occurred_at)})),nextCursor:rows.length>limit?rows[limit-1].id:null};
}

export async function handleBillingLifecycleRequest(request,db,identity){
  if(!identity?.tenantId)return json({error:"unauthorized"},401);
  const url=new URL(request.url);
  const match=/^\/v1\/billing\/subscriptions\/([^/]+)(?:\/(cancel|events))?$/.exec(url.pathname.replace(/\/$/,""));
  if(!match)return json({error:"not_found"},404);
  let subscriptionId;
  try{subscriptionId=decodeURIComponent(match[1]);valid(subscriptionId,"subscriptionId");}
  catch(error){return json({error:"invalid_subscription_id"},400);}
  const action=match[2]||"events";
  const required=request.method==="GET"?"billing:read":"billing:write";
  if(!(identity.scopes||[]).some(scope=>scope==="*"||scope===required))return json({error:"insufficient_scope"},403);
  try{
    if(action==="cancel"&&request.method==="POST"){
      const declared=request.headers.get("content-length");
      if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>8192))return json({error:"request_too_large"},413);
      const raw=await request.text();
      if(new TextEncoder().encode(raw).byteLength>8192)return json({error:"request_too_large"},413);
      let body;try{body=JSON.parse(raw);}catch{return json({error:"invalid_json"},400);}
      const result=await scheduleSubscriptionCancellation(db,{tenantId:identity.tenantId,subscriptionId,idempotencyKey:body?.idempotencyKey});
      return json(result,result.replayed?200:202);
    }
    if(action==="events"&&request.method==="GET"){
      const allowed=new Set(["limit","after"]);
      if([...url.searchParams.keys()].some(key=>!allowed.has(key)))return json({error:"invalid_billing_parameter"},400);
      const raw=url.searchParams.get("limit");
      if(raw!==null&&!/^\d+$/.test(raw))return json({error:"invalid_limit"},400);
      return json(await listSubscriptionLifecycleEvents(db,{tenantId:identity.tenantId,subscriptionId,limit:raw===null?50:Number(raw),after:url.searchParams.get("after")||""}));
    }
    return json({error:"method_not_allowed"},405);
  }catch(error){
    if(error instanceof TypeError||error instanceof RangeError)return json({error:"invalid_request",detail:error.message},400);
    if(error.code==="subscription_not_found")return json({error:"subscription_not_found"},404);
    if(error.code==="subscription_not_cancellable"||error.code==="subscription_transition_conflict"||error.code==="idempotency_conflict"||error.code==="idempotency_in_progress")return json({error:error.code},409);
    return json({error:"billing_lifecycle_unavailable"},503);
  }
}
