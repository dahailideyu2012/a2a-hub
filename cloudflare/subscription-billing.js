const SUBSCRIPTION_STATUSES = new Set(["incomplete","trialing","active","past_due","canceled","unpaid"]);
const TRANSITIONS = Object.freeze({
  incomplete: new Set(["incomplete","trialing","active","canceled","unpaid"]),
  trialing: new Set(["trialing","active","past_due","canceled","unpaid"]),
  active: new Set(["active","past_due","canceled","unpaid"]),
  past_due: new Set(["past_due","active","canceled","unpaid"]),
  unpaid: new Set(["unpaid","active","canceled"]),
  canceled: new Set(["canceled"]),
});
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
function json(body,status=200){return new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"}});}
function valid(value,name){if(typeof value!=="string"||!ID.test(value))throw new TypeError(name+" is invalid");return value;}
function safeCurrency(value){if(typeof value!=="string"||!/^[A-Z]{3}$/.test(value))throw new TypeError("currency must be an uppercase ISO currency code");return value;}

export async function getSubscription(db,tenantId){
  valid(tenantId,"tenantId");
  const row=await db.prepare("SELECT s.id,s.plan_code,s.status,s.provider,s.provider_subscription_id,s.current_period_start,s.current_period_end,s.cancel_at_period_end,s.canceled_at,s.created_at,s.updated_at,p.included_units FROM subscriptions s JOIN plan_catalog p ON p.plan_code=s.plan_code WHERE s.tenant_id=? ORDER BY s.updated_at DESC,s.id DESC LIMIT 1").bind(tenantId).first();
  if(!row)return null;
  return {id:row.id,plan:row.plan_code,status:row.status,provider:row.provider,providerSubscriptionId:row.provider_subscription_id,currentPeriodStart:row.current_period_start,currentPeriodEnd:row.current_period_end,cancelAtPeriodEnd:Boolean(row.cancel_at_period_end),canceledAt:row.canceled_at,includedUnits:Number(row.included_units),createdAt:row.created_at,updatedAt:row.updated_at};
}

export async function listBillingInvoices(db,tenantId,{limit=50,after="",status="",subscriptionId="",provider="",since,until}={}) {
  valid(tenantId,"tenantId");
  if(!Number.isInteger(limit)||limit<1||limit>100)throw new RangeError("limit must be 1-100");
  if(after&&(typeof after!=="string"||!ID.test(after)))throw new TypeError("cursor is invalid");
  if(status&&!["draft","open","paid","void","uncollectible"].includes(status))throw new TypeError("status is invalid");
  if(subscriptionId)valid(subscriptionId,"subscriptionId");
  if(provider)valid(provider,"provider");
  if(since!==undefined&&(!Number.isSafeInteger(since)||since<0))throw new TypeError("since must be a non-negative integer");
  if(until!==undefined&&(!Number.isSafeInteger(until)||until<0))throw new TypeError("until must be a non-negative integer");
  if(since!==undefined&&until!==undefined&&(until<=since||until-since>366*24*60*60))throw new RangeError("invoice time range is invalid; maximum range is 366 days");

  const columns="id,subscription_id,provider_invoice_id,invoice_number,status,currency,amount_due,amount_paid,period_start,period_end,issued_at,paid_at,created_at";
  const hasFilters=Boolean(status||subscriptionId||provider||since!==undefined||until!==undefined);
  let cursor=null;
  if(after){
    const cursorQuery=hasFilters
      ? db.prepare("SELECT id,created_at FROM billing_invoices WHERE tenant_id=? AND id=? AND (?='' OR status=?) AND (?='' OR subscription_id=?) AND (?='' OR provider=?) AND (? IS NULL OR created_at>=?) AND (? IS NULL OR created_at<?) LIMIT 1")
        .bind(tenantId,after,status,status,subscriptionId,subscriptionId,provider,provider,since??null,since??null,until??null,until??null)
      : db.prepare("SELECT id,created_at FROM billing_invoices WHERE tenant_id=? AND id=? LIMIT 1").bind(tenantId,after);
    cursor=await cursorQuery.first();
    if(!cursor)throw new TypeError("cursor is invalid for the current invoice filters");
  }

  let query;
  if(!hasFilters){
    query=cursor
      ? db.prepare("SELECT id,subscription_id,provider_invoice_id,invoice_number,status,currency,amount_due,amount_paid,period_start,period_end,issued_at,paid_at,created_at FROM billing_invoices WHERE tenant_id=? AND (created_at<? OR (created_at=? AND id<?)) ORDER BY created_at DESC,id DESC LIMIT ?")
        .bind(tenantId,cursor.created_at,cursor.created_at,cursor.id,limit+1)
      : db.prepare("SELECT id,subscription_id,provider_invoice_id,invoice_number,status,currency,amount_due,amount_paid,period_start,period_end,issued_at,paid_at,created_at FROM billing_invoices WHERE tenant_id=? ORDER BY created_at DESC,id DESC LIMIT ?")
        .bind(tenantId,limit+1);
  }else{
    const filters=["(?='' OR status=?)","(?='' OR subscription_id=?)","(?='' OR provider=?)","(? IS NULL OR created_at>=?)","(? IS NULL OR created_at<?)"];
    const filterArgs=[status,status,subscriptionId,subscriptionId,provider,provider,since??null,since??null,until??null,until??null];
    query=cursor
      ? db.prepare("SELECT "+columns+" FROM billing_invoices WHERE tenant_id=? AND "+filters.join(" AND ")+" AND (created_at<? OR (created_at=? AND id<?)) ORDER BY created_at DESC,id DESC LIMIT ?")
        .bind(tenantId,...filterArgs,cursor.created_at,cursor.created_at,cursor.id,limit+1)
      : db.prepare("SELECT "+columns+" FROM billing_invoices WHERE tenant_id=? AND "+filters.join(" AND ")+" ORDER BY created_at DESC,id DESC LIMIT ?")
        .bind(tenantId,...filterArgs,limit+1);
  }
  const result=await query.all();
  const rows=result.results||[];
  const items=rows.slice(0,limit).map(r=>({id:r.id,subscriptionId:r.subscription_id,providerInvoiceId:r.provider_invoice_id,invoiceNumber:r.invoice_number,status:r.status,currency:r.currency,amountDue:Number(r.amount_due),amountPaid:Number(r.amount_paid),periodStart:r.period_start,periodEnd:r.period_end,issuedAt:r.issued_at,paidAt:r.paid_at,createdAt:r.created_at}));
  return {items,nextCursor:rows.length>limit?items.at(-1).id:null};
}

export async function getBillingInvoiceSummary(db,tenantId){
  valid(tenantId,"tenantId");
  const result=await db.prepare("SELECT currency,status,COUNT(*) AS invoice_count,COALESCE(SUM(amount_due),0) AS amount_due,COALESCE(SUM(amount_paid),0) AS amount_paid FROM billing_invoices WHERE tenant_id=? GROUP BY currency,status ORDER BY currency ASC,status ASC").bind(tenantId).all();
  return {
    groups:(result.results||[]).map(row=>({
      currency:row.currency,
      status:row.status,
      invoiceCount:Number(row.invoice_count||0),
      amountDue:Number(row.amount_due||0),
      amountPaid:Number(row.amount_paid||0),
    })),
  };
}

export async function getBillingInvoice(db,tenantId,invoiceId){
  valid(tenantId,"tenantId");
  valid(invoiceId,"invoiceId");
  const row=await db.prepare("SELECT id,subscription_id,provider_invoice_id,invoice_number,status,currency,amount_due,amount_paid,period_start,period_end,issued_at,paid_at,created_at FROM billing_invoices WHERE tenant_id=? AND id=? LIMIT 1").bind(tenantId,invoiceId).first();
  if(!row)return null;
  return {id:row.id,subscriptionId:row.subscription_id,providerInvoiceId:row.provider_invoice_id,invoiceNumber:row.invoice_number,status:row.status,currency:row.currency,amountDue:Number(row.amount_due),amountPaid:Number(row.amount_paid),periodStart:row.period_start,periodEnd:row.period_end,issuedAt:row.issued_at,paidAt:row.paid_at,createdAt:row.created_at};
}

// Call only after the provider signature has been verified by the webhook adapter.
export async function applyVerifiedSubscriptionEvent(db,event,now=Math.floor(Date.now()/1000)){
  if(event?.verified!==true)throw new TypeError("provider event must be signature-verified");
  const provider=valid(event.provider,"provider");
  const providerEventId=valid(event.providerEventId,"providerEventId");
  const tenantId=valid(event.tenantId,"tenantId");
  const providerSubscriptionId=valid(event.providerSubscriptionId,"providerSubscriptionId");
  const planCode=valid(event.planCode,"planCode");
  const status=event.status;
  if(!SUBSCRIPTION_STATUSES.has(status))throw new TypeError("subscription status is invalid");
  if(!Number.isSafeInteger(now)||now<0)throw new TypeError("timestamp is invalid");
  const periodStart=event.currentPeriodStart??null,periodEnd=event.currentPeriodEnd??null;
  if(periodStart!==null&&(!Number.isSafeInteger(periodStart)||periodStart<0))throw new TypeError("period start is invalid");
  if(periodEnd!==null&&(!Number.isSafeInteger(periodEnd)||periodEnd<=(periodStart??0)))throw new TypeError("period end is invalid");
  const digest=event.payloadDigest;
  if(typeof digest!=="string"||!/^[a-f0-9]{64}$/.test(digest))throw new TypeError("payload digest must be SHA-256 hex");

  const readPrior=()=>db.prepare("SELECT tenant_id,payload_digest,status FROM billing_provider_events WHERE provider=? AND provider_event_id=? LIMIT 1").bind(provider,providerEventId).first();
  const resolvePrior=(prior)=>{
    if(!prior||prior.tenant_id!==tenantId||prior.payload_digest!==digest){const error=new Error("provider event id conflicts with different content");error.code="event_conflict";throw error;}
    if(prior.status==="applied")return {applied:true,replayed:true};
    if(prior.status==="rejected")return {applied:false,replayed:true,reason:"previously_rejected"};
    const error=new Error("provider event is already processing");error.code="event_processing";throw error;
  };
  const prior=await readPrior();
  if(prior)return resolvePrior(prior);

  const existing=await db.prepare("SELECT id,status FROM subscriptions WHERE tenant_id=? AND provider=? AND provider_subscription_id=? LIMIT 1").bind(tenantId,provider,providerSubscriptionId).first();
  if(existing&&!TRANSITIONS[existing.status]?.has(status))return {applied:false,replayed:false,reason:"invalid_status_transition"};

  const eventId=crypto.randomUUID(),subscriptionId=crypto.randomUUID();
  const eventType=typeof event.type==="string"&&event.type.length>0&&event.type.length<=128?event.type:"subscription.updated";
  const insertEvent=db.prepare("INSERT INTO billing_provider_events(id,provider,provider_event_id,tenant_id,event_type,payload_digest,status,received_at) SELECT ?,?,?,?,?,?,'pending',? FROM tenants WHERE id=? AND status='active' ON CONFLICT(provider,provider_event_id) DO NOTHING")
    .bind(eventId,provider,providerEventId,tenantId,eventType,digest,now,tenantId);
  const applySubscription=existing
    ? db.prepare("UPDATE subscriptions SET plan_code=?,status=?,current_period_start=?,current_period_end=?,cancel_at_period_end=?,canceled_at=?,updated_at=? WHERE tenant_id=? AND id=? AND status=? AND changes()=1 AND EXISTS (SELECT 1 FROM tenants WHERE id=? AND status='active')")
      .bind(planCode,status,periodStart,periodEnd,event.cancelAtPeriodEnd?1:0,status==="canceled"?(event.canceledAt??now):null,now,tenantId,existing.id,existing.status,tenantId)
    : db.prepare("INSERT INTO subscriptions(id,tenant_id,plan_code,status,provider,provider_subscription_id,current_period_start,current_period_end,cancel_at_period_end,canceled_at,created_at,updated_at) SELECT ?,id,?,?,?,?,?,?,?,?,?,? FROM tenants WHERE id=? AND status='active' AND changes()=1")
      .bind(subscriptionId,planCode,status,provider,providerSubscriptionId,periodStart,periodEnd,event.cancelAtPeriodEnd?1:0,status==="canceled"?(event.canceledAt??now):null,now,now,tenantId);
  const updateTenant=db.prepare("UPDATE tenants SET plan_code=?,updated_at=? WHERE id=? AND status='active' AND changes()=1")
    .bind(status==="active"||status==="trialing"?planCode:"free",now,tenantId);
  const markApplied=db.prepare("UPDATE billing_provider_events SET status='applied',processed_at=? WHERE provider=? AND provider_event_id=? AND tenant_id=? AND status='pending' AND changes()=1")
    .bind(now,provider,providerEventId,tenantId);

  let results;
  try{
    results=await db.batch([insertEvent,applySubscription,updateTenant,markApplied]);
  }catch(error){
    const raced=await readPrior();
    if(raced)return resolvePrior(raced);
    throw error;
  }
  const inserted=Number(results?.[0]?.meta?.changes||0);
  const subscriptionChanges=Number(results?.[1]?.meta?.changes||0);
  const tenantChanges=Number(results?.[2]?.meta?.changes||0);
  const applied=Number(results?.[3]?.meta?.changes||0);
  if(inserted===0){
    const raced=await readPrior();
    if(raced)return resolvePrior(raced);
    const error=new Error("tenant is inactive or provider event was not persisted");error.code="tenant_inactive";throw error;
  }
  if(subscriptionChanges!==1){
    await db.prepare("UPDATE billing_provider_events SET status='rejected',rejection_code='subscription_state_changed',processed_at=? WHERE provider=? AND provider_event_id=? AND tenant_id=? AND status='pending'")
      .bind(now,provider,providerEventId,tenantId).run();
    return {applied:false,replayed:false,reason:"subscription_changed_concurrently"};
  }
  if(tenantChanges!==1||applied!==1)throw new Error("billing event batch did not complete all fenced writes");
  return {applied:true,replayed:false,subscriptionId:existing?.id??subscriptionId};
}

export function prepareInvoiceSnapshot(db,invoice,now=Math.floor(Date.now()/1000),requirePriorChange=false){
  const tenantId=valid(invoice?.tenantId,"tenantId"),provider=valid(invoice.provider,"provider"),providerInvoiceId=valid(invoice.providerInvoiceId,"providerInvoiceId");
  const currency=safeCurrency(invoice.currency);
  if(!["draft","open","paid","void","uncollectible"].includes(invoice.status))throw new TypeError("invoice status is invalid");
  for(const key of ["amountDue","amountPaid"])if(!Number.isSafeInteger(invoice[key])||invoice[key]<0)throw new TypeError(key+" must be a non-negative integer in minor currency units");
  if(invoice.amountPaid>invoice.amountDue)throw new RangeError("amountPaid cannot exceed amountDue");
  if(!Number.isSafeInteger(now)||now<0)throw new TypeError("timestamp is invalid");
  const id=crypto.randomUUID();
  const guard=requirePriorChange?" AND changes()=1":"";
  const statement=db.prepare("INSERT INTO billing_invoices(id,tenant_id,subscription_id,provider,provider_invoice_id,invoice_number,status,currency,amount_due,amount_paid,period_start,period_end,issued_at,paid_at,created_at) SELECT ?,?,s.id,?,?,?,?,?,?,?,?,?,?,?,? FROM tenants t LEFT JOIN subscriptions s ON s.tenant_id=t.id AND s.provider=? AND s.provider_subscription_id=? WHERE t.id=? AND t.status='active'"+guard+" ON CONFLICT(provider,provider_invoice_id) DO UPDATE SET status=excluded.status,amount_due=excluded.amount_due,amount_paid=excluded.amount_paid,paid_at=excluded.paid_at WHERE billing_invoices.tenant_id=excluded.tenant_id")
    .bind(id,tenantId,provider,providerInvoiceId,invoice.invoiceNumber??null,invoice.status,currency,invoice.amountDue,invoice.amountPaid,invoice.periodStart??null,invoice.periodEnd??null,invoice.issuedAt??null,invoice.paidAt??null,now,provider,invoice.providerSubscriptionId??"",tenantId);
  return {statement,tenantId,provider,providerInvoiceId};
}

export async function upsertInvoiceSnapshot(db,invoice,now=Math.floor(Date.now()/1000)){
  const prepared=prepareInvoiceSnapshot(db,invoice,now,false);
  const result=await prepared.statement.run();
  if(Number(result.meta?.changes||0)!==1){
    const prior=await db.prepare("SELECT tenant_id FROM billing_invoices WHERE provider=? AND provider_invoice_id=?").bind(prepared.provider,prepared.providerInvoiceId).first();
    if(prior&&prior.tenant_id!==prepared.tenantId){const error=new Error("provider invoice id is already bound to another tenant");error.code="invoice_conflict";throw error;}
    throw new Error("invoice tenant is inactive or missing");
  }
  return {accepted:true,providerInvoiceId:prepared.providerInvoiceId};
}

export async function listBillingProviderEvents(db,tenantId,{limit=50,after="",status="",type="",since,until}={}) {
  valid(tenantId,"tenantId");
  if(!Number.isInteger(limit)||limit<1||limit>100)throw new RangeError("limit must be 1-100");
  if(after&&!ID.test(after))throw new TypeError("cursor is invalid");
  if(status&&!["pending","applied","rejected"].includes(status))throw new TypeError("status is invalid");
  if(type&&!ID.test(type))throw new TypeError("type is invalid");
  if(since!==undefined&&(!Number.isSafeInteger(since)||since<0))throw new TypeError("since must be a non-negative safe integer");
  if(until!==undefined&&(!Number.isSafeInteger(until)||until<0))throw new TypeError("until must be a non-negative safe integer");
  if(since!==undefined&&until!==undefined&&(until<=since||until-since>366*86400))throw new RangeError("provider event time range is invalid or exceeds 366 days");
  const clauses=["tenant_id=?","id>?"];
  const args=[tenantId,after];
  if(status){clauses.push("status=?");args.push(status);}
  if(type){clauses.push("event_type=?");args.push(type);}
  if(since!==undefined){clauses.push("received_at>=?");args.push(since);}
  if(until!==undefined){clauses.push("received_at<?");args.push(until);}
  args.push(limit+1);
  const result=await db.prepare("SELECT id,provider,provider_event_id,event_type,status,received_at,processed_at,rejection_code FROM billing_provider_events WHERE "+clauses.join(" AND ")+" ORDER BY id ASC LIMIT ?").bind(...args).all();
  const rows=result.results||[];
  return {
    items:rows.slice(0,limit).map(row=>({
      id:row.id,provider:row.provider,providerEventId:row.provider_event_id,
      type:row.event_type,status:row.status,receivedAt:row.received_at,
      processedAt:row.processed_at,rejectionCode:row.rejection_code,
    })),
    nextCursor:rows.length>limit?rows[limit-1].id:null,
  };
}

export async function getBillingProviderEventSummary(db,tenantId,{since,until}={}) {
  valid(tenantId,"tenantId");
  if(since!==undefined&&(!Number.isSafeInteger(since)||since<0))throw new TypeError("since must be a non-negative safe integer");
  if(until!==undefined&&(!Number.isSafeInteger(until)||until<0))throw new TypeError("until must be a non-negative safe integer");
  if(since!==undefined&&until!==undefined&&(until<=since||until-since>366*86400))throw new RangeError("provider event time range is invalid or exceeds 366 days");
  const clauses=["tenant_id=?"],args=[tenantId];
  if(since!==undefined){clauses.push("received_at>=?");args.push(since);}
  if(until!==undefined){clauses.push("received_at<?");args.push(until);}
  const result=await db.prepare(
    "SELECT status,event_type,COUNT(*) AS event_count,MIN(received_at) AS first_received_at,MAX(received_at) AS last_received_at FROM billing_provider_events WHERE "+clauses.join(" AND ")+" GROUP BY status,event_type ORDER BY status ASC,event_type ASC"
  ).bind(...args).all();
  return {groups:(result.results||[]).map(row=>({
    status:row.status,type:row.event_type,eventCount:Number(row.event_count||0),
    firstReceivedAt:row.first_received_at??null,lastReceivedAt:row.last_received_at??null,
  }))};
}

export async function getBillingProviderEventDailySummary(db,tenantId,{since,until}={}) {
  valid(tenantId,"tenantId");
  if(!Number.isSafeInteger(since)||since<0)throw new TypeError("since must be a non-negative safe integer");
  if(!Number.isSafeInteger(until)||until<0)throw new TypeError("until must be a non-negative safe integer");
  if(until<=since||until-since>90*86400)throw new RangeError("provider event daily summary range is invalid or exceeds 90 days");
  const result=await db.prepare(
    "SELECT date(received_at,'unixepoch') AS day,status,COUNT(*) AS event_count FROM billing_provider_events WHERE tenant_id=? AND received_at>=? AND received_at<? GROUP BY day,status ORDER BY day ASC,status ASC"
  ).bind(tenantId,since,until).all();
  return {days:(result.results||[]).map(row=>({
    day:row.day,status:row.status,eventCount:Number(row.event_count||0),
  }))};
}


export async function getBillingProviderEventLatencySummary(db,tenantId,{since,until}={}) {
  valid(tenantId,"tenantId");
  if(!Number.isSafeInteger(since)||since<0)throw new TypeError("since must be a non-negative safe integer");
  if(!Number.isSafeInteger(until)||until<0)throw new TypeError("until must be a non-negative safe integer");
  if(until<=since||until-since>90*86400)throw new RangeError("provider event latency range is invalid or exceeds 90 days");
  const result=await db.prepare(
    "SELECT provider,status,COUNT(*) AS event_count,AVG(processed_at-received_at) AS average_seconds,MIN(processed_at-received_at) AS minimum_seconds,MAX(processed_at-received_at) AS maximum_seconds FROM billing_provider_events WHERE tenant_id=? AND received_at>=? AND received_at<? AND processed_at IS NOT NULL AND processed_at>=received_at GROUP BY provider,status ORDER BY provider ASC,status ASC"
  ).bind(tenantId,since,until).all();
  return {groups:(result.results||[]).map(row=>({
    provider:row.provider,status:row.status,eventCount:Number(row.event_count||0),
    averageProcessingSeconds:row.average_seconds===null?null:Number(Number(row.average_seconds).toFixed(2)),
    minimumProcessingSeconds:row.minimum_seconds===null?null:Number(row.minimum_seconds),
    maximumProcessingSeconds:row.maximum_seconds===null?null:Number(row.maximum_seconds),
  }))};
}

export async function getBillingInvoiceOutstandingAgingSummary(db,tenantId,{asOf,provider}={}) {
  valid(tenantId,"tenantId");
  if(!Number.isSafeInteger(asOf)||asOf<0)throw new TypeError("asOf must be a non-negative safe integer");
  if(provider!==undefined&&(typeof provider!=="string"||provider.length<1||provider.length>64))throw new TypeError("provider must be 1-64 characters");
  const where=["tenant_id=?","status='open'","amount_due>amount_paid","COALESCE(issued_at,created_at)<=?"];
  const args=[asOf,asOf,asOf,tenantId,asOf];
  if(provider!==undefined){where.push("provider=?");args.push(provider);}
  const result=await db.prepare(
    "SELECT currency,age_bucket,COUNT(*) AS invoice_count,COALESCE(SUM(outstanding_amount),0) AS outstanding_amount FROM (SELECT currency,amount_due-amount_paid AS outstanding_amount,CASE WHEN ?-COALESCE(issued_at,created_at)<31*86400 THEN '0-30' WHEN ?-COALESCE(issued_at,created_at)<61*86400 THEN '31-60' WHEN ?-COALESCE(issued_at,created_at)<91*86400 THEN '61-90' ELSE '91+' END AS age_bucket FROM billing_invoices WHERE "+where.join(" AND ")+") GROUP BY currency,age_bucket ORDER BY currency ASC,CASE age_bucket WHEN '0-30' THEN 0 WHEN '31-60' THEN 1 WHEN '61-90' THEN 2 ELSE 3 END ASC"
  ).bind(...args).all();
  return {groups:(result.results||[]).map(row=>({
    currency:row.currency,agingBucket:row.age_bucket,
    invoiceCount:Number(row.invoice_count||0),outstandingAmount:Number(row.outstanding_amount||0),
  }))};
}

export async function getBillingSubscriptionRenewalSummary(db,tenantId,{since,until,plan,status}={}) {
  valid(tenantId,"tenantId");
  if(!Number.isSafeInteger(since)||since<0)throw new TypeError("since must be a non-negative safe integer");
  if(!Number.isSafeInteger(until)||until<0)throw new TypeError("until must be a non-negative safe integer");
  if(until<=since||until-since>366*86400)throw new RangeError("subscription renewal range is invalid or exceeds 366 days");
  if(plan!==undefined&&(typeof plan!=="string"||plan.length<1||plan.length>64))throw new TypeError("plan must be 1-64 characters");
  if(status!==undefined&&!["active","trialing","past_due"].includes(status))throw new TypeError("status is not supported");
  const clauses=["tenant_id=?","status IN ('active','trialing','past_due')","current_period_end>=?","current_period_end<?"];
  const args=[tenantId,since,until];
  if(plan!==undefined){clauses.push("plan_code=?");args.push(plan);}
  if(status!==undefined){clauses.push("status=?");args.push(status);}
  const result=await db.prepare(
    "SELECT status,plan_code,cancel_at_period_end,COUNT(*) AS subscription_count,MIN(current_period_end) AS first_period_end,MAX(current_period_end) AS last_period_end FROM subscriptions WHERE "+clauses.join(" AND ")+" GROUP BY status,plan_code,cancel_at_period_end ORDER BY status ASC,plan_code ASC,cancel_at_period_end ASC"
  ).bind(...args).all();
  return {groups:(result.results||[]).map(row=>({
    status:row.status,plan:row.plan_code,cancelAtPeriodEnd:Boolean(row.cancel_at_period_end),
    subscriptionCount:Number(row.subscription_count||0),firstPeriodEnd:row.first_period_end,lastPeriodEnd:row.last_period_end,
  }))};
}

export async function getBillingSubscriptionCancellationHorizonSummary(db,tenantId,{since,until}={}) {
  valid(tenantId,"tenantId");
  if(!Number.isSafeInteger(since)||since<0)throw new TypeError("since must be a non-negative safe integer");
  if(!Number.isSafeInteger(until)||until<0)throw new TypeError("until must be a non-negative safe integer");
  if(until<=since||until-since>366*86400)throw new RangeError("subscription cancellation horizon must be at most 366 days");
  const result=await db.prepare(
    "SELECT status,plan_code,CASE WHEN current_period_end<? THEN '0-7' WHEN current_period_end<? THEN '8-30' WHEN current_period_end<? THEN '31-90' ELSE '91+' END AS horizon_bucket,COUNT(*) AS subscription_count,MIN(current_period_end) AS first_period_end,MAX(current_period_end) AS last_period_end FROM subscriptions WHERE tenant_id=? AND status IN ('active','trialing','past_due') AND cancel_at_period_end=1 AND current_period_end>=? AND current_period_end<? GROUP BY status,plan_code,horizon_bucket ORDER BY status ASC,plan_code ASC,CASE horizon_bucket WHEN '0-7' THEN 0 WHEN '8-30' THEN 1 WHEN '31-90' THEN 2 ELSE 3 END ASC"
  ).bind(since+7*86400,since+31*86400,since+91*86400,tenantId,since,until).all();
  return {groups:(result.results||[]).map(row=>({
    status:row.status,plan:row.plan_code,horizon:row.horizon_bucket,
    subscriptionCount:Number(row.subscription_count||0),firstPeriodEnd:row.first_period_end,lastPeriodEnd:row.last_period_end,
  }))};
}

export async function getBillingProviderEvent(db,tenantId,eventId) {
  valid(tenantId,"tenantId");
  valid(eventId,"eventId");
  const row=await db.prepare(
    "SELECT id,provider,provider_event_id,event_type,status,received_at,processed_at,rejection_code FROM billing_provider_events WHERE tenant_id=? AND id=? LIMIT 1"
  ).bind(tenantId,eventId).first();
  if(!row)return null;
  return { id:row.id,provider:row.provider,providerEventId:row.provider_event_id,type:row.event_type,
    status:row.status,receivedAt:row.received_at,processedAt:row.processed_at,rejectionCode:row.rejection_code };
}

export async function handleBillingReadRequest(request,db,identity){
  if(!identity?.tenantId)return json({error:"unauthorized"},401);
  if(!(identity.scopes||[]).some(s=>s==="*"||s==="billing:read"))return json({error:"insufficient_scope"},403);
  const url=new URL(request.url);
  try{
    if(request.method==="GET"&&url.pathname==="/v1/billing/subscriptions/summary"){
      if(url.search)return json({error:"invalid_billing_parameter"},400);
      return json(await getBillingSubscriptionSummary(db,identity.tenantId));
    }
    const subscriptionDetailMatch=/^\/v1\/billing\/subscriptions\/([^/]+)$/.exec(url.pathname);
    if(subscriptionDetailMatch){
      if(request.method!=="GET")return json({error:"method_not_allowed"},405);
      if(url.search)return json({error:"invalid_billing_parameter"},400);
      let subscriptionId;
      try{subscriptionId=decodeURIComponent(subscriptionDetailMatch[1]);valid(subscriptionId,"subscriptionId");}
      catch{return json({error:"invalid_subscription_id"},400);}
      const subscription=await getBillingSubscription(db,identity.tenantId,subscriptionId);
      return subscription?json({subscription}):json({error:"subscription_not_found"},404);
    }
    if(request.method==="GET"&&url.pathname==="/v1/billing/subscriptions"){
      const allowed=new Set(["limit","after","status","planCode","provider","since","until"]);
      const keys=[...url.searchParams.keys()];
      if(keys.some(key=>!allowed.has(key))||[...allowed].some(key=>url.searchParams.getAll(key).length>1)||[...url.searchParams.entries()].some(([,value])=>value===""))return json({error:"invalid_billing_parameter"},400);
      const integer=name=>{
        const raw=url.searchParams.get(name);
        if(raw===null)return undefined;
        if(!/^\d+$/.test(raw))throw new TypeError(name+" must be an integer");
        const value=Number(raw);
        if(!Number.isSafeInteger(value))throw new TypeError(name+" must be a safe integer");
        return value;
      };
      return json(await listBillingSubscriptions(db,identity.tenantId,{
        limit:integer("limit")??50,after:url.searchParams.get("after")||"",
        status:url.searchParams.get("status")||"",planCode:url.searchParams.get("planCode")||"",
        provider:url.searchParams.get("provider")||"",since:integer("since"),until:integer("until"),
      }));
    }
    if(request.method==="GET"&&url.pathname==="/v1/billing/subscription")return json({subscription:await getSubscription(db,identity.tenantId)});
    if(request.method==="GET"&&url.pathname==="/v1/billing/events"){
      const allowed=new Set(["limit","after","status","type","since","until"]);
      const keys=[...url.searchParams.keys()];
      if(keys.some(k=>!allowed.has(k))||keys.some(k=>url.searchParams.getAll(k).length!==1))return json({error:"invalid_billing_parameter"},400);
      if(["status","type"].some(k=>url.searchParams.has(k)&&url.searchParams.get(k)===""))return json({error:"invalid_billing_parameter"},400);
      const integer=(name)=>{
        const raw=url.searchParams.get(name);
        if(raw===null)return undefined;
        if(!/^\d+$/.test(raw)||!Number.isSafeInteger(Number(raw)))throw new TypeError(name+" must be a safe integer");
        return Number(raw);
      };
      return json(await listBillingProviderEvents(db,identity.tenantId,{
        limit:integer("limit")??50,after:url.searchParams.get("after")||"",
        status:url.searchParams.get("status")||"",type:url.searchParams.get("type")||"",
        since:integer("since"),until:integer("until"),
      }));
    }
    if(request.method==="GET"&&url.pathname==="/v1/billing/invoices/summary"){
      if(url.search)return json({error:"invalid_billing_parameter"},400);
      return json(await getBillingInvoiceSummary(db,identity.tenantId));
    }
    const invoiceMatch=/^\/v1\/billing\/invoices\/([^/]+)$/.exec(url.pathname);
    if(invoiceMatch){
      if(request.method!=="GET")return json({error:"method_not_allowed"},405);
      if(url.search)return json({error:"invalid_billing_parameter"},400);
      let invoiceId;
      try{invoiceId=decodeURIComponent(invoiceMatch[1]);valid(invoiceId,"invoiceId");}
      catch{return json({error:"invalid_invoice_id"},400);}
      const invoice=await getBillingInvoice(db,identity.tenantId,invoiceId);
      return invoice?json({invoice}):json({error:"invoice_not_found"},404);
    }
    if(request.method==="GET"&&url.pathname==="/v1/billing/invoices"){
      const allowed=new Set(["limit","after","status","subscriptionId","provider","since","until"]);
      const keys=[...url.searchParams.keys()];
      if(keys.some(k=>!allowed.has(k))||keys.some(k=>url.searchParams.getAll(k).length!==1))return json({error:"invalid_billing_parameter"},400);
      if(url.searchParams.has("after")&&url.searchParams.get("after")==="")return json({error:"invalid_billing_parameter"},400);
      if([...url.searchParams.entries()].some(([,value])=>value===""))return json({error:"invalid_billing_parameter"},400);
      const parseInteger=(name)=>{
        const raw=url.searchParams.get(name);
        if(raw===null)return undefined;
        if(!/^\d+$/.test(raw))throw new TypeError(name+" must be an integer");
        const value=Number(raw);
        if(!Number.isSafeInteger(value))throw new TypeError(name+" must be a safe integer");
        return value;
      };
      return json(await listBillingInvoices(db,identity.tenantId,{
        limit:parseInteger("limit")??50,
        after:url.searchParams.get("after")||"",
        status:url.searchParams.get("status")||"",
        subscriptionId:url.searchParams.get("subscriptionId")||"",
        provider:url.searchParams.get("provider")||"",
        since:parseInteger("since"),
        until:parseInteger("until"),
      }));
    }
    return json({error:"not_found"},404);
  }catch(error){
    if(error instanceof TypeError||error instanceof RangeError)return json({error:"invalid_request",detail:error.message},400);
    if(error.code==="invoice_conflict")return json({error:"invoice_conflict"},409);
    return json({error:"billing_unavailable"},503);
  }
}


export async function listBillingSubscriptions(db, tenantId, { limit = 50, after = "", status = "", planCode = "", provider = "", since, until } = {}) {
  valid(tenantId, "tenantId");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError("limit must be 1-100");
  if (after) valid(after, "cursor");
  if (status && !SUBSCRIPTION_STATUSES.has(status)) throw new TypeError("status is invalid");
  if (planCode) valid(planCode, "planCode");
  if (provider) valid(provider, "provider");
  if (since !== undefined && (!Number.isSafeInteger(since) || since < 0)) throw new TypeError("since must be a non-negative integer");
  if (until !== undefined && (!Number.isSafeInteger(until) || until < 0)) throw new TypeError("until must be a non-negative integer");
  if (since !== undefined && until !== undefined && (until <= since || until - since > 366 * 86400)) throw new RangeError("subscription time range is invalid or exceeds 366 days");
  const filters = "s.tenant_id=? AND (?='' OR s.status=?) AND (?='' OR s.plan_code=?) AND (?='' OR s.provider=?) AND (? IS NULL OR s.created_at>=?) AND (? IS NULL OR s.created_at<?)";
  const filterArgs = [tenantId, status, status, planCode, planCode, provider, provider, since ?? null, since ?? null, until ?? null, until ?? null];
  let cursor = null;
  if (after) {
    cursor = await db.prepare("SELECT s.id,s.created_at FROM subscriptions s WHERE " + filters + " AND s.id=? LIMIT 1")
      .bind(...filterArgs, after).first();
    if (!cursor) throw new TypeError("cursor is invalid for the current subscription filters");
  }
  const sql = "SELECT s.id,s.plan_code,s.status,s.provider,s.provider_subscription_id,s.current_period_start,s.current_period_end,s.cancel_at_period_end,s.canceled_at,s.created_at,s.updated_at,p.included_units FROM subscriptions s JOIN plan_catalog p ON p.plan_code=s.plan_code WHERE " + filters +
    (cursor ? " AND (s.created_at<? OR (s.created_at=? AND s.id<?))" : "") +
    " ORDER BY s.created_at DESC,s.id DESC LIMIT ?";
  const args = cursor
    ? [...filterArgs, cursor.created_at, cursor.created_at, cursor.id, limit + 1]
    : [...filterArgs, limit + 1];
  const result = await db.prepare(sql).bind(...args).all();
  const rows = result.results || [];
  const items = rows.slice(0, limit).map(row => ({
    id: row.id, plan: row.plan_code, status: row.status, provider: row.provider,
    providerSubscriptionId: row.provider_subscription_id,
    currentPeriodStart: row.current_period_start, currentPeriodEnd: row.current_period_end,
    cancelAtPeriodEnd: Boolean(row.cancel_at_period_end), canceledAt: row.canceled_at,
    includedUnits: Number(row.included_units), createdAt: row.created_at, updatedAt: row.updated_at,
  }));
  return { items, nextCursor: rows.length > limit ? items.at(-1).id : null };
}

export async function getBillingSubscription(db, tenantId, subscriptionId) {
  valid(tenantId, "tenantId");
  valid(subscriptionId, "subscriptionId");
  const row = await db.prepare("SELECT s.id,s.plan_code,s.status,s.provider,s.provider_subscription_id,s.current_period_start,s.current_period_end,s.cancel_at_period_end,s.canceled_at,s.created_at,s.updated_at,p.included_units FROM subscriptions s JOIN plan_catalog p ON p.plan_code=s.plan_code WHERE s.tenant_id=? AND s.id=? LIMIT 1")
    .bind(tenantId, subscriptionId).first();
  if (!row) return null;
  return {
    id: row.id, plan: row.plan_code, status: row.status, provider: row.provider,
    providerSubscriptionId: row.provider_subscription_id,
    currentPeriodStart: row.current_period_start, currentPeriodEnd: row.current_period_end,
    cancelAtPeriodEnd: Boolean(row.cancel_at_period_end), canceledAt: row.canceled_at,
    includedUnits: Number(row.included_units), createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

export async function getBillingSubscriptionSummary(db, tenantId) {
  valid(tenantId, "tenantId");
  const result = await db.prepare("SELECT status,plan_code,COUNT(*) AS subscription_count,SUM(CASE WHEN cancel_at_period_end=1 THEN 1 ELSE 0 END) AS scheduled_to_cancel_count FROM subscriptions WHERE tenant_id=? GROUP BY status,plan_code ORDER BY status ASC,plan_code ASC")
    .bind(tenantId).all();
  return {
    groups: (result.results || []).map(row => ({
      status: row.status, plan: row.plan_code,
      subscriptionCount: Number(row.subscription_count || 0),
      scheduledToCancelCount: Number(row.scheduled_to_cancel_count || 0),
    })),
  };
}
