const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function validateRange(tenantId,{since,until,provider=""}={}) {
  if(typeof tenantId!=="string"||!ID.test(tenantId)) throw new TypeError("tenantId is invalid");
  if(!Number.isSafeInteger(since)||since<0||!Number.isSafeInteger(until)||until<=since) throw new RangeError("invoice analytics time range is invalid");
  if(until-since>366*86400) throw new RangeError("invoice analytics range exceeds 366 days");
  if(provider!==""&&(typeof provider!=="string"||!ID.test(provider))) throw new TypeError("provider is invalid");
}

export async function getInvoiceCollectionDaily(db,tenantId,{since,until,provider=""}={}) {
  validateRange(tenantId,{since,until,provider});
  const result=await db.prepare("SELECT strftime('%Y-%m-%d',paid_at,'unixepoch') AS day,currency,provider,COUNT(*) AS invoice_count,COALESCE(SUM(amount_paid),0) AS amount_paid FROM billing_invoices WHERE tenant_id=? AND status='paid' AND paid_at>=? AND paid_at<? AND (?='' OR provider=?) GROUP BY day,currency,provider ORDER BY day ASC,currency ASC,provider ASC")
    .bind(tenantId,since,until,provider,provider).all();
  return {period:{since,until},groups:(result.results||[]).map(row=>({day:row.day,currency:row.currency,provider:row.provider,invoiceCount:Number(row.invoice_count||0),amountPaid:Number(row.amount_paid||0)}))};
}

export async function getInvoicePaymentLatency(db,tenantId,{since,until,provider=""}={}) {
  validateRange(tenantId,{since,until,provider});
  const result=await db.prepare("SELECT currency,provider,COUNT(*) AS invoice_count,AVG(paid_at-issued_at) AS average_seconds,MIN(paid_at-issued_at) AS minimum_seconds,MAX(paid_at-issued_at) AS maximum_seconds FROM billing_invoices WHERE tenant_id=? AND status='paid' AND issued_at IS NOT NULL AND paid_at>=issued_at AND paid_at>=? AND paid_at<? AND (?='' OR provider=?) GROUP BY currency,provider ORDER BY currency ASC,provider ASC")
    .bind(tenantId,since,until,provider,provider).all();
  return {period:{since,until},groups:(result.results||[]).map(row=>({currency:row.currency,provider:row.provider,invoiceCount:Number(row.invoice_count||0),averageSeconds:row.average_seconds===null?null:Number(row.average_seconds),minimumSeconds:row.minimum_seconds===null?null:Number(row.minimum_seconds),maximumSeconds:row.maximum_seconds===null?null:Number(row.maximum_seconds)}))};
}

export async function getInvoiceCollectionRate(db,tenantId,{since,until,provider=""}={}) {
  validateRange(tenantId,{since,until,provider});
  const result=await db.prepare("SELECT currency,provider,COUNT(*) AS invoice_count,SUM(CASE WHEN status='paid' THEN 1 ELSE 0 END) AS paid_count,SUM(CASE WHEN status='open' THEN 1 ELSE 0 END) AS open_count,COALESCE(SUM(amount_due),0) AS amount_due,COALESCE(SUM(amount_paid),0) AS amount_paid FROM billing_invoices WHERE tenant_id=? AND status IN ('open','paid','uncollectible') AND issued_at>=? AND issued_at<? AND (?='' OR provider=?) GROUP BY currency,provider ORDER BY currency ASC,provider ASC")
    .bind(tenantId,since,until,provider,provider).all();
  return {period:{since,until},groups:(result.results||[]).map(row=>{const amountDue=Number(row.amount_due||0),amountPaid=Number(row.amount_paid||0);return {currency:row.currency,provider:row.provider,invoiceCount:Number(row.invoice_count||0),paidCount:Number(row.paid_count||0),openCount:Number(row.open_count||0),amountDue,amountPaid,outstandingAmount:Math.max(0,amountDue-amountPaid),collectionRateBps:amountDue>0?Math.round(amountPaid*10000/amountDue):null};})};
}


const DAY = 86400;
function validateTenantRange(tenantId, { since, until } = {}) {
  if (typeof tenantId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(tenantId)) throw new TypeError("tenantId is invalid");
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(until) || until <= since) throw new RangeError("billing analytics time range is invalid");
  if (until - since > 366 * DAY) throw new RangeError("billing analytics range exceeds 366 days");
}

export async function getSubscriptionRenewalHorizon(db, tenantId, asOf = Math.floor(Date.now() / 1000)) {
  if (typeof tenantId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(tenantId)) throw new TypeError("tenantId is invalid");
  if (!Number.isSafeInteger(asOf) || asOf < 0 || asOf > Number.MAX_SAFE_INTEGER - 90 * DAY) throw new RangeError("subscription renewal asOf is invalid");
  const result = await db.prepare("SELECT CASE WHEN current_period_end IS NULL THEN 'no_period_end' WHEN current_period_end<=? THEN 'overdue' WHEN current_period_end<=? THEN 'within_7_days' WHEN current_period_end<=? THEN 'within_30_days' WHEN current_period_end<=? THEN 'within_90_days' ELSE 'beyond_90_days' END AS renewal_horizon,plan_code,status,COUNT(*) AS subscription_count FROM subscriptions WHERE tenant_id=? AND status IN ('active','trialing','past_due') GROUP BY renewal_horizon,plan_code,status ORDER BY CASE renewal_horizon WHEN 'overdue' THEN 0 WHEN 'within_7_days' THEN 1 WHEN 'within_30_days' THEN 2 WHEN 'within_90_days' THEN 3 WHEN 'beyond_90_days' THEN 4 ELSE 5 END,plan_code ASC,status ASC")
    .bind(asOf, asOf + 7 * DAY, asOf + 30 * DAY, asOf + 90 * DAY, tenantId).all();
  return { asOf, groups: (result.results || []).map(row => ({ renewalHorizon: row.renewal_horizon, planCode: row.plan_code, status: row.status, subscriptionCount: Number(row.subscription_count || 0) })) };
}

export async function getSubscriptionCreatedDaily(db, tenantId, { since, until } = {}) {
  validateTenantRange(tenantId, { since, until });
  const result = await db.prepare("SELECT strftime('%Y-%m-%d',created_at,'unixepoch') AS day,plan_code,status,COUNT(*) AS subscription_count FROM subscriptions WHERE tenant_id=? AND created_at>=? AND created_at<? GROUP BY day,plan_code,status ORDER BY day ASC,plan_code ASC,status ASC")
    .bind(tenantId, since, until).all();
  return { period: { since, until }, days: (result.results || []).map(row => ({ day: row.day, planCode: row.plan_code, status: row.status, subscriptionCount: Number(row.subscription_count || 0) })) };
}

export async function getBillingProviderFailureDaily(db, tenantId, { since, until } = {}) {
  validateTenantRange(tenantId, { since, until });
  const result = await db.prepare("SELECT strftime('%Y-%m-%d',received_at,'unixepoch') AS day,provider,event_type,COUNT(*) AS rejected_count FROM billing_provider_events WHERE tenant_id=? AND status='rejected' AND received_at>=? AND received_at<? GROUP BY day,provider,event_type ORDER BY day ASC,provider ASC,event_type ASC")
    .bind(tenantId, since, until).all();
  return { period: { since, until }, days: (result.results || []).map(row => ({ day: row.day, provider: row.provider, eventType: row.event_type, rejectedCount: Number(row.rejected_count || 0) })) };
}


export async function getInvoiceIssuedDaily(db,tenantId,{since,until}={}){
 validateTenantRange(tenantId,{since,until});
 const result=await db.prepare("SELECT strftime('%Y-%m-%d',issued_at,'unixepoch') AS day,status,currency,provider,COUNT(*) AS invoice_count,COALESCE(SUM(amount_due),0) AS amount_due FROM billing_invoices WHERE tenant_id=? AND issued_at IS NOT NULL AND issued_at>=? AND issued_at<? GROUP BY day,status,currency,provider ORDER BY day ASC,currency ASC,provider ASC,status ASC")
  .bind(tenantId,since,until).all();
 return {period:{since,until},days:(result.results||[]).map(r=>({day:r.day,status:r.status,currency:r.currency,provider:r.provider,invoiceCount:Number(r.invoice_count||0),amountDue:Number(r.amount_due||0)}))};
}

export async function getInvoiceOutstandingDaily(db,tenantId,{since,until}={}){
 validateTenantRange(tenantId,{since,until});
 const result=await db.prepare("SELECT strftime('%Y-%m-%d',issued_at,'unixepoch') AS day,currency,provider,COUNT(*) AS invoice_count,COALESCE(SUM(amount_due-amount_paid),0) AS outstanding_amount FROM billing_invoices WHERE tenant_id=? AND status='open' AND issued_at IS NOT NULL AND issued_at>=? AND issued_at<? AND amount_due>amount_paid GROUP BY day,currency,provider ORDER BY day ASC,currency ASC,provider ASC")
  .bind(tenantId,since,until).all();
 return {period:{since,until},days:(result.results||[]).map(r=>({day:r.day,currency:r.currency,provider:r.provider,invoiceCount:Number(r.invoice_count||0),outstandingAmount:Number(r.outstanding_amount||0)}))};
}

export async function getInvoicePaymentLatencyDaily(db,tenantId,{since,until}={}){
 validateTenantRange(tenantId,{since,until});
 const result=await db.prepare("SELECT strftime('%Y-%m-%d',paid_at,'unixepoch') AS day,currency,provider,COUNT(*) AS invoice_count,AVG(paid_at-issued_at) AS average_seconds,MIN(paid_at-issued_at) AS minimum_seconds,MAX(paid_at-issued_at) AS maximum_seconds FROM billing_invoices WHERE tenant_id=? AND status='paid' AND issued_at IS NOT NULL AND paid_at IS NOT NULL AND paid_at>=issued_at AND paid_at>=? AND paid_at<? GROUP BY day,currency,provider ORDER BY day ASC,currency ASC,provider ASC")
  .bind(tenantId,since,until).all();
 return {period:{since,until},days:(result.results||[]).map(r=>({day:r.day,currency:r.currency,provider:r.provider,invoiceCount:Number(r.invoice_count||0),averageSeconds:r.average_seconds==null?null:Number(r.average_seconds),minimumSeconds:r.minimum_seconds==null?null:Number(r.minimum_seconds),maximumSeconds:r.maximum_seconds==null?null:Number(r.maximum_seconds)}))};
}
