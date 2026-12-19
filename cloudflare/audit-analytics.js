const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
function validate(tenantId,{since,until}={},maxDays=366){
 if(typeof tenantId!=="string"||!ID.test(tenantId))throw new TypeError("tenantId is invalid");
 if(!Number.isSafeInteger(since)||since<0||!Number.isSafeInteger(until)||until<=since||until-since>maxDays*86400)throw new RangeError("audit analytics range is invalid");
}
export async function getAuditHourlySummary(db,tenantId,range){
 validate(tenantId,range,31);
 const {since,until}=range;
 const result=await db.prepare("SELECT strftime('%Y-%m-%dT%H:00:00Z',occurred_at,'unixepoch') AS hour,action,outcome,COUNT(*) AS event_count FROM audit_events WHERE tenant_id=? AND occurred_at>=? AND occurred_at<? GROUP BY hour,action,outcome ORDER BY hour ASC,action ASC,outcome ASC").bind(tenantId,since,until).all();
 return {period:{since,until},hours:(result.results||[]).map(r=>({hour:r.hour,action:r.action,outcome:r.outcome,eventCount:Number(r.event_count||0)}))};
}
export async function getAuditTopActors(db,tenantId,{since,until,limit=20}={}){
 validate(tenantId,{since,until});
 if(!Number.isInteger(limit)||limit<1||limit>50)throw new RangeError("limit must be 1-50");
 const result=await db.prepare("SELECT actor_key_id,COUNT(*) AS event_count,SUM(CASE WHEN outcome='denied' THEN 1 ELSE 0 END) AS denied_count,SUM(CASE WHEN outcome='failure' THEN 1 ELSE 0 END) AS failure_count,MAX(occurred_at) AS last_occurred_at FROM audit_events WHERE tenant_id=? AND occurred_at>=? AND occurred_at<? AND actor_key_id IS NOT NULL GROUP BY actor_key_id ORDER BY event_count DESC,actor_key_id ASC LIMIT ?").bind(tenantId,since,until,limit).all();
 return {period:{since,until},items:(result.results||[]).map(r=>({actorKeyId:r.actor_key_id,eventCount:Number(r.event_count||0),deniedCount:Number(r.denied_count||0),failureCount:Number(r.failure_count||0),lastOccurredAt:r.last_occurred_at}))};
}
export async function getAuditDenialDaily(db,tenantId,{since,until}={}){
 validate(tenantId,{since,until});
 const result=await db.prepare("SELECT strftime('%Y-%m-%d',occurred_at,'unixepoch') AS day,action,COUNT(*) AS denied_count FROM audit_events WHERE tenant_id=? AND occurred_at>=? AND occurred_at<? AND outcome='denied' GROUP BY day,action ORDER BY day ASC,action ASC").bind(tenantId,since,until).all();
 return {period:{since,until},days:(result.results||[]).map(r=>({day:r.day,action:r.action,deniedCount:Number(r.denied_count||0)}))};
}
