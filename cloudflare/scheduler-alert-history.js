const LANES=Object.freeze(["agent_interconnect","security_permissions","billing_operations","platform_operations","quality_infrastructure"]);
const EVENT_TYPES=Object.freeze(["opened","updated","resolved"]);
const ALERT_TYPES=Object.freeze(["backlog_high","oldest_ready_high","expired_leases","retry_spike","terminal_failures"]);
const MAX_LIMIT=200;
function validate({afterId,limit,lane,eventType,alertType}) {
 if(afterId!==null&&afterId!==undefined&&(!Number.isSafeInteger(afterId)||afterId<0)) throw new RangeError("afterId is invalid");
 if(!Number.isInteger(limit)||limit<1||limit>MAX_LIMIT) throw new RangeError("limit is invalid");
 if(lane!=null&&!LANES.includes(lane)) throw new TypeError("lane is invalid");
 if(eventType!=null&&!EVENT_TYPES.includes(eventType)) throw new TypeError("eventType is invalid");
 if(alertType!=null&&!ALERT_TYPES.includes(alertType)) throw new TypeError("alertType is invalid");
}
function safeInteger(value){const n=Number(value);return Number.isSafeInteger(n)&&n>=0?n:null;}
/** Read an append-only alert event page using an increasing ID cursor. */
export async function listSchedulerAlertHistory(db,{afterId=null,limit=50,lane=null,eventType=null,alertType=null}={}) {
 validate({afterId,limit,lane,eventType,alertType});
 const result=await db.prepare("SELECT id,lane,alert_type,event_type,current_value,threshold_value,occurred_at FROM scheduler_alert_events WHERE (? IS NULL OR id>?) AND (? IS NULL OR lane=?) AND (? IS NULL OR event_type=?) AND (? IS NULL OR alert_type=?) ORDER BY id ASC LIMIT ?")
 .bind(afterId??null,afterId??null,lane??null,lane??null,eventType??null,eventType??null,alertType??null,alertType??null,limit+1).all();
 const rows=result.results||[],hasMore=rows.length>limit,page=rows.slice(0,limit);
 const items=page.map(row=>({id:safeInteger(row.id),lane:row.lane,alertType:row.alert_type,eventType:row.event_type,currentValue:safeInteger(row.current_value),thresholdValue:safeInteger(row.threshold_value),occurredAt:safeInteger(row.occurred_at)})).filter(x=>x.id!==null);
 const last=items[items.length-1];
 return {items,limit,hasMore,nextAfterId:hasMore&&last?last.id:null};
}
export {LANES,EVENT_TYPES,ALERT_TYPES,MAX_LIMIT};
