const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;const DIGEST=/^[0-9a-f]{64}$/;
function id(v,n){if(typeof v!=="string"||!ID.test(v))throw new TypeError(n+" is invalid");}function integer(v,n,min=0){if(!Number.isSafeInteger(v)||v<min)throw new TypeError(n+" is invalid");}
export async function reserveBillingQuota(db,input){
 id(input?.tenantId,"tenantId");id(input?.requestKey,"requestKey");integer(input.periodStart,"periodStart");integer(input.periodEnd,"periodEnd",1);integer(input.includedUnits,"includedUnits");integer(input.units,"units",1);integer(input.now,"now");
 if(input.periodEnd<=input.periodStart||input.now<input.periodStart||input.now>=input.periodEnd)throw new RangeError("billing period is invalid");if(input.units>input.includedUnits)return {status:"insufficient_quota"};
 const reservationId=crypto.randomUUID();const results=await db.batch([
  db.prepare("INSERT INTO billing_quota_buckets(tenant_id,period_start,period_end,included_units,updated_at) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM tenants WHERE id=? AND status='active') ON CONFLICT(tenant_id,period_start) DO NOTHING").bind(input.tenantId,input.periodStart,input.periodEnd,input.includedUnits,input.now,input.tenantId),
  db.prepare("INSERT INTO billing_quota_reservations(id,tenant_id,request_key,period_start,units,status,created_at,updated_at) SELECT ?,?,?,?,?, 'reserved',?,? WHERE EXISTS(SELECT 1 FROM tenants WHERE id=? AND status='active') AND EXISTS(SELECT 1 FROM billing_quota_buckets WHERE tenant_id=? AND period_start=? AND period_end=? AND reserved_units+consumed_units+?<=included_units) ON CONFLICT(tenant_id,request_key) DO NOTHING RETURNING id").bind(reservationId,input.tenantId,input.requestKey,input.periodStart,input.units,input.now,input.now,input.tenantId,input.tenantId,input.periodStart,input.periodEnd,input.units),
  db.prepare("UPDATE billing_quota_buckets SET reserved_units=reserved_units+?,updated_at=? WHERE tenant_id=? AND period_start=? AND changes()=1").bind(input.units,input.now,input.tenantId,input.periodStart)
 ]);
 const existing=await db.prepare("SELECT id,period_start,units,status FROM billing_quota_reservations WHERE tenant_id=? AND request_key=? LIMIT 1").bind(input.tenantId,input.requestKey).first();
 if(existing){if(Number(existing.period_start)!==input.periodStart||Number(existing.units)!==input.units)return {status:"request_conflict"};return {status:results?.[1]?.meta?.changes===1?"reserved":"replayed",reservationId:existing.id,units:Number(existing.units),reservationStatus:existing.status};}
 const bucket=await db.prepare("SELECT included_units,reserved_units,consumed_units FROM billing_quota_buckets WHERE tenant_id=? AND period_start=? LIMIT 1").bind(input.tenantId,input.periodStart).first();
 return bucket?{status:"insufficient_quota",availableUnits:Number(bucket.included_units)-Number(bucket.reserved_units)-Number(bucket.consumed_units)}:{status:"tenant_unavailable"};
}
export async function settleBillingQuotaReservation(db,{tenantId,requestKey,outcome,digest,now}){
 id(tenantId,"tenantId");id(requestKey,"requestKey");if(!["consume","release"].includes(outcome))throw new TypeError("outcome is invalid");if(outcome==="consume"&&(typeof digest!=="string"||!DIGEST.test(digest)))throw new TypeError("digest is invalid");integer(now,"now");
 const row=await db.prepare("SELECT id,period_start,units,status FROM billing_quota_reservations WHERE tenant_id=? AND request_key=? LIMIT 1").bind(tenantId,requestKey).first();
 if(!row)return {status:"reservation_not_found"};
 if(row.status!=="reserved"){if(outcome==="consume"){const ledger=await db.prepare("SELECT payload_digest FROM billing_usage_ledger WHERE tenant_id=? AND request_key=? LIMIT 1").bind(tenantId,requestKey).first();return ledger?.payload_digest===digest?{status:"replayed"}:{status:"settlement_conflict"};}return {status:"settlement_conflict"};}
 const next=outcome==="consume"?"consumed":"released";const stmts=[
  db.prepare("UPDATE billing_quota_reservations SET status=?,updated_at=? WHERE tenant_id=? AND request_key=? AND status='reserved'").bind(next,now,tenantId,requestKey),
  db.prepare("UPDATE billing_quota_buckets SET reserved_units=reserved_units-?,consumed_units=consumed_units+?,updated_at=? WHERE tenant_id=? AND period_start=? AND reserved_units>=? AND changes()=1").bind(Number(row.units),outcome==="consume"?Number(row.units):0,now,tenantId,Number(row.period_start),Number(row.units))
 ];
 if(outcome==="consume")stmts.push(db.prepare("INSERT INTO billing_usage_ledger(id,tenant_id,request_key,event_type,units,period_start,period_end,payload_digest,occurred_at,recorded_at) SELECT ?,r.tenant_id,r.request_key,'consumed',r.units,b.period_start,b.period_end,?,?,? FROM billing_quota_reservations r JOIN billing_quota_buckets b ON b.tenant_id=r.tenant_id AND b.period_start=r.period_start WHERE r.tenant_id=? AND r.request_key=? AND r.status='consumed' ON CONFLICT(tenant_id,request_key) DO NOTHING").bind(crypto.randomUUID(),digest,now,now,tenantId,requestKey));
 const result=await db.batch(stmts);if(Number(result?.[0]?.meta?.changes||0)!==1)return {status:"settlement_conflict"};return {status:outcome==="consume"?"consumed":"released",units:Number(row.units)};
}
