const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DAY=86400;
function validateRange(tenantId,{since,until}={}){
 if(typeof tenantId!=="string"||!ID.test(tenantId))throw new TypeError("tenantId is invalid");
 if(!Number.isSafeInteger(since)||since<0||!Number.isSafeInteger(until)||until<=since)throw new RangeError("subscription event analytics range is invalid");
 if(until-since>366*DAY)throw new RangeError("subscription event analytics range exceeds 366 days");
}
export async function getSubscriptionEventDailySummary(db,tenantId,{since,until}={}){
 validateRange(tenantId,{since,until});
 const result=await db.prepare("SELECT strftime('%Y-%m-%d',occurred_at,'unixepoch') AS day,event_type,from_status,to_status,COUNT(*) AS event_count FROM subscription_events WHERE tenant_id=? AND occurred_at>=? AND occurred_at<? GROUP BY day,event_type,from_status,to_status ORDER BY day ASC,event_type ASC,from_status ASC,to_status ASC").bind(tenantId,since,until).all();
 return {period:{since,until},days:(result.results||[]).map(r=>({day:r.day,eventType:r.event_type,fromStatus:r.from_status,toStatus:r.to_status,eventCount:Number(r.event_count||0)}))};
}
export async function getSubscriptionTransitionSummary(db,tenantId,{since,until}={}){
 validateRange(tenantId,{since,until});
 const result=await db.prepare("SELECT event_type,from_status,to_status,COUNT(*) AS event_count,MIN(occurred_at) AS first_occurred_at,MAX(occurred_at) AS last_occurred_at FROM subscription_events WHERE tenant_id=? AND occurred_at>=? AND occurred_at<? GROUP BY event_type,from_status,to_status ORDER BY event_type ASC,from_status ASC,to_status ASC").bind(tenantId,since,until).all();
 return {period:{since,until},groups:(result.results||[]).map(r=>({eventType:r.event_type,fromStatus:r.from_status,toStatus:r.to_status,eventCount:Number(r.event_count||0),firstOccurredAt:r.first_occurred_at,lastOccurredAt:r.last_occurred_at}))};
}
export async function getSubscriptionEventTypeSummary(db,tenantId,{since,until}={}){
 validateRange(tenantId,{since,until});
 const result=await db.prepare("SELECT event_type,COUNT(*) AS event_count,MIN(occurred_at) AS first_occurred_at,MAX(occurred_at) AS last_occurred_at FROM subscription_events WHERE tenant_id=? AND occurred_at>=? AND occurred_at<? GROUP BY event_type ORDER BY event_type ASC").bind(tenantId,since,until).all();
 return {period:{since,until},groups:(result.results||[]).map(r=>({eventType:r.event_type,eventCount:Number(r.event_count||0),firstOccurredAt:r.first_occurred_at,lastOccurredAt:r.last_occurred_at}))};
}
