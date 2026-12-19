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
