const LANES=["agent_interconnect","security_permissions","billing_operations","platform_operations","quality_infrastructure"];
function int(v,n,min,max){if(!Number.isSafeInteger(v)||v<min||v>max)throw new RangeError(n+" is invalid");}
export async function getSchedulerLeaseExpiryOutcomes(db,{from,to,lane=null,limit=5}={}){
 int(from,"from",0,Number.MAX_SAFE_INTEGER);int(to,"to",1,Number.MAX_SAFE_INTEGER);
 if(to<=from||to-from>604800)throw new RangeError("time window is invalid");
 if(lane!==null&&!LANES.includes(lane))throw new TypeError("lane is invalid");
 int(limit,"limit",1,5);
 const r=await db.prepare("SELECT lane,COUNT(*) AS outcome_attempts,SUM(CASE WHEN outcome='lease_expired' THEN 1 ELSE 0 END) AS lease_expired_count,SUM(CASE WHEN outcome='retry_scheduled' THEN 1 ELSE 0 END) AS retry_scheduled_count,SUM(CASE WHEN outcome='terminal_failure' THEN 1 ELSE 0 END) AS terminal_failure_count,AVG(MAX(0,finished_at-started_at)) AS average_attempt_seconds,MAX(MAX(0,finished_at-started_at)) AS max_attempt_seconds FROM automation_task_attempts WHERE outcome IN ('lease_expired','retry_scheduled','terminal_failure') AND finished_at>=? AND finished_at<? AND (? IS NULL OR lane=?) GROUP BY lane ORDER BY lane LIMIT ?").bind(from,to,lane,lane,limit).all();
 const items=(r.results||[]).map(x=>({lane:x.lane,outcomeAttempts:Number(x.outcome_attempts||0),leaseExpiredCount:Number(x.lease_expired_count||0),retryScheduledCount:Number(x.retry_scheduled_count||0),terminalFailureCount:Number(x.terminal_failure_count||0),averageAttemptSeconds:Number(x.average_attempt_seconds||0),maxAttemptSeconds:Number(x.max_attempt_seconds||0)}));
 return {from,to,totalAttempts:items.reduce((s,x)=>s+x.outcomeAttempts,0),items};
}
