const LANES=["agent_interconnect","security_permissions","billing_operations","platform_operations","quality_infrastructure"];
const OUTCOMES=["completed","retry_scheduled","terminal_failure","lease_expired"];
function integer(v,n,min,max){if(!Number.isSafeInteger(v)||v<min||v>max)throw new RangeError(n+" is invalid");}
export async function getSchedulerThroughputTrends(db,{from,to,bucketSeconds=3600,lane=null,outcome=null,limit=3500}={}){
 integer(from,"from",0,Number.MAX_SAFE_INTEGER);integer(to,"to",1,Number.MAX_SAFE_INTEGER);
 if(to<=from||to-from>604800)throw new RangeError("time window is invalid");
 integer(bucketSeconds,"bucketSeconds",3600,86400);integer(limit,"limit",1,3500);
 if(lane!==null&&!LANES.includes(lane))throw new TypeError("lane is invalid");
 if(outcome!==null&&!OUTCOMES.includes(outcome))throw new TypeError("outcome is invalid");
 const r=await db.prepare("SELECT lane,outcome,CAST(finished_at / ? AS INTEGER) * ? AS bucket_start,COUNT(*) AS attempt_count,SUM(CASE WHEN finished_at>=started_at THEN finished_at-started_at ELSE 0 END) AS total_duration_seconds,MAX(CASE WHEN finished_at>=started_at THEN finished_at-started_at ELSE 0 END) AS max_duration_seconds FROM automation_task_attempts WHERE finished_at>=? AND finished_at<? AND (? IS NULL OR lane=?) AND (? IS NULL OR outcome=?) GROUP BY lane,outcome,CAST(finished_at / ? AS INTEGER) ORDER BY bucket_start ASC,lane ASC,outcome ASC LIMIT ?").bind(bucketSeconds,bucketSeconds,from,to,lane,lane,outcome,outcome,bucketSeconds,limit).all();
 const items=(r.results||[]).map(x=>({lane:x.lane,outcome:x.outcome,bucketStart:Number(x.bucket_start),attemptCount:Number(x.attempt_count||0),totalDurationSeconds:Number(x.total_duration_seconds||0),maxDurationSeconds:Number(x.max_duration_seconds||0)}));
 return {from,to,bucketSeconds,groupCount:items.length,totalAttempts:items.reduce((s,x)=>s+x.attemptCount,0),items};
}
