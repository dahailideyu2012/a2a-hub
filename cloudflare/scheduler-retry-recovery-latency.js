const LANES=["agent_interconnect","security_permissions","billing_operations","platform_operations","quality_infrastructure"];
function integer(v,n,min,max){if(!Number.isSafeInteger(v)||v<min||v>max)throw new RangeError(n+" is invalid");}
export async function getSchedulerRetryRecoveryLatency(db,{from,to,lane=null,limit=5}={}){
 integer(from,"from",0,Number.MAX_SAFE_INTEGER);integer(to,"to",1,Number.MAX_SAFE_INTEGER);
 if(to<=from||to-from>604800)throw new RangeError("time window is invalid");
 if(lane!==null&&!LANES.includes(lane))throw new TypeError("lane is invalid");
 integer(limit,"limit",1,5);
 const r=await db.prepare("SELECT a.lane,COUNT(*) AS retry_count,SUM(CASE WHEN n.id IS NOT NULL THEN 1 ELSE 0 END) AS recovered_count,SUM(CASE WHEN n.id IS NULL THEN 1 ELSE 0 END) AS awaiting_retry_count,AVG(MAX(0,a.retry_at-a.finished_at)) AS planned_delay_avg_seconds,MAX(MAX(0,a.retry_at-a.finished_at)) AS planned_delay_max_seconds,AVG(CASE WHEN n.started_at>=a.retry_at THEN n.started_at-a.retry_at WHEN n.id IS NOT NULL THEN 0 ELSE NULL END) AS recovery_lag_avg_seconds,MAX(CASE WHEN n.started_at>=a.retry_at THEN n.started_at-a.retry_at WHEN n.id IS NOT NULL THEN 0 ELSE NULL END) AS recovery_lag_max_seconds FROM automation_task_attempts a LEFT JOIN automation_task_attempts n ON n.task_id=a.task_id AND n.attempt_no=a.attempt_no+1 WHERE a.outcome='retry_scheduled' AND a.retry_at IS NOT NULL AND a.finished_at>=? AND a.finished_at<? AND (? IS NULL OR a.lane=?) GROUP BY a.lane ORDER BY a.lane ASC LIMIT ?").bind(from,to,lane,lane,limit).all();
 const items=(r.results||[]).map(x=>({lane:x.lane,retryCount:Number(x.retry_count||0),recoveredCount:Number(x.recovered_count||0),awaitingRetryCount:Number(x.awaiting_retry_count||0),plannedDelayAverageSeconds:Number(x.planned_delay_avg_seconds||0),plannedDelayMaxSeconds:Number(x.planned_delay_max_seconds||0),recoveryLagAverageSeconds:x.recovery_lag_avg_seconds==null?null:Number(x.recovery_lag_avg_seconds),recoveryLagMaxSeconds:x.recovery_lag_max_seconds==null?null:Number(x.recovery_lag_max_seconds)}));
 return {from,to,groupCount:items.length,totalRetries:items.reduce((s,x)=>s+x.retryCount,0),items};
}
