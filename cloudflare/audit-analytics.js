const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DAY=86400;
function validTenant(tenantId){if(typeof tenantId!=="string"||!ID.test(tenantId))throw new TypeError("tenantId is invalid");}
function validRange(tenantId,{since,until}={}){validTenant(tenantId);if(!Number.isSafeInteger(since)||since<0||!Number.isSafeInteger(until)||until<=since)throw new RangeError("audit analytics range is invalid");if(until-since>366*DAY)throw new RangeError("audit analytics range exceeds 366 days");}
export async function getAuditActorOutcomeDaily(db,tenantId,{since,until}={}){
 validRange(tenantId,{since,until});
 const result=await db.prepare("SELECT strftime('%Y-%m-%d',occurred_at,'unixepoch') AS day,outcome,COUNT(*) AS event_count FROM audit_events WHERE tenant_id=? AND occurred_at>=? AND occurred_at<? GROUP BY day,outcome ORDER BY day ASC,outcome ASC").bind(tenantId,since,until).all();
 return {period:{since,until},days:(result.results||[]).map(r=>({day:r.day,outcome:r.outcome,eventCount:Number(r.event_count||0)}))};
}
export async function getAuditResourceTypeDaily(db,tenantId,{since,until}={}){
 validRange(tenantId,{since,until});
 const result=await db.prepare("SELECT strftime('%Y-%m-%d',occurred_at,'unixepoch') AS day,resource_type,outcome,COUNT(*) AS event_count FROM audit_events WHERE tenant_id=? AND occurred_at>=? AND occurred_at<? GROUP BY day,resource_type,outcome ORDER BY day ASC,resource_type ASC,outcome ASC").bind(tenantId,since,until).all();
 return {period:{since,until},days:(result.results||[]).map(r=>({day:r.day,resourceType:r.resource_type,outcome:r.outcome,eventCount:Number(r.event_count||0)}))};
}
export async function getAuditFailureAgeSummary(db,tenantId,{asOf}={}){
 validTenant(tenantId);
 if(!Number.isSafeInteger(asOf)||asOf<7*DAY)throw new RangeError("asOf must be a safe integer at least 7 days");
 const result=await db.prepare("SELECT outcome,CASE WHEN occurred_at>=? THEN '0-1h' WHEN occurred_at>=? THEN '1-24h' WHEN occurred_at>=? THEN '1-7d' ELSE '7d+' END AS age_bucket,COUNT(*) AS event_count,MIN(occurred_at) AS first_occurred_at,MAX(occurred_at) AS last_occurred_at FROM audit_events WHERE tenant_id=? AND outcome IN ('denied','failure') AND occurred_at<=? GROUP BY outcome,age_bucket ORDER BY outcome ASC,CASE age_bucket WHEN '0-1h' THEN 0 WHEN '1-24h' THEN 1 WHEN '1-7d' THEN 2 ELSE 3 END ASC").bind(asOf-3600,asOf-86400,asOf-7*DAY,tenantId,asOf).all();
 return {asOf,groups:(result.results||[]).map(r=>({outcome:r.outcome,ageBucket:r.age_bucket,eventCount:Number(r.event_count||0),firstOccurredAt:r.first_occurred_at,lastOccurredAt:r.last_occurred_at}))};
}
