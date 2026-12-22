const LANES=["agent_interconnect","security_permissions","billing_operations","platform_operations","quality_infrastructure"];
const TYPES=["backlog_high","oldest_ready_high","expired_leases","retry_spike","terminal_failures"];
const EVENTS=["opened","updated","resolved"];
function integer(v,n,min,max){if(!Number.isSafeInteger(v)||v<min||v>max)throw new RangeError(n+" is invalid");}
export async function getSchedulerAlertChurn(db,{from,to,lane=null,alertType=null,limit=2400}={}){
 integer(from,"from",0,Number.MAX_SAFE_INTEGER);integer(to,"to",1,Number.MAX_SAFE_INTEGER);
 if(to<=from||to-from>2592000)throw new RangeError("time window is invalid");
 if(lane!==null&&!LANES.includes(lane))throw new TypeError("lane is invalid");
 if(alertType!==null&&!TYPES.includes(alertType))throw new TypeError("alertType is invalid");
 integer(limit,"limit",1,2400);
 const r=await db.prepare("SELECT lane,alert_type,event_type,CAST(occurred_at / 86400 AS INTEGER) * 86400 AS day_start,COUNT(*) AS event_count,MIN(occurred_at) AS first_event_at,MAX(occurred_at) AS last_event_at FROM scheduler_alert_events WHERE occurred_at>=? AND occurred_at<? AND (? IS NULL OR lane=?) AND (? IS NULL OR alert_type=?) AND event_type IN ('opened','updated','resolved') GROUP BY lane,alert_type,event_type,CAST(occurred_at / 86400 AS INTEGER) ORDER BY day_start ASC,lane ASC,alert_type ASC,event_type ASC LIMIT ?").bind(from,to,lane,lane,alertType,alertType,limit).all();
 const items=(r.results||[]).map(x=>({lane:x.lane,alertType:x.alert_type,eventType:x.event_type,dayStart:Number(x.day_start),eventCount:Number(x.event_count||0),firstEventAt:Number(x.first_event_at),lastEventAt:Number(x.last_event_at)}));
 return {from,to,groupCount:items.length,totalEvents:items.reduce((s,x)=>s+x.eventCount,0),items};
}
