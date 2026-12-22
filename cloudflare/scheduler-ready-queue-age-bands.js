const LANES=["agent_interconnect","security_permissions","billing_operations","platform_operations","quality_infrastructure"];
function int(v,n,min,max){if(!Number.isSafeInteger(v)||v<min||v>max)throw new RangeError(n+" is invalid");}
export async function getSchedulerReadyQueueAgeBands(db,{now=Math.floor(Date.now()/1000),lane=null,limit=20}={}){
 int(now,"now",0,Number.MAX_SAFE_INTEGER);if(lane!==null&&!LANES.includes(lane))throw new TypeError("lane is invalid");int(limit,"limit",1,20);
 const r=await db.prepare("SELECT lane,CASE WHEN ?-available_at<60 THEN 'under_1m' WHEN ?-available_at<300 THEN '1m_to_5m' WHEN ?-available_at<3600 THEN '5m_to_1h' ELSE 'over_1h' END AS age_band,COUNT(*) AS task_count,AVG(MAX(0,?-available_at)) AS average_age_seconds,MAX(MAX(0,?-available_at)) AS max_age_seconds,MIN(available_at) AS oldest_ready_at FROM automation_tasks WHERE status='ready' AND available_at<=? AND (? IS NULL OR lane=?) GROUP BY lane,age_band ORDER BY lane,CASE age_band WHEN 'under_1m' THEN 1 WHEN '1m_to_5m' THEN 2 WHEN '5m_to_1h' THEN 3 ELSE 4 END LIMIT ?").bind(now,now,now,now,now,now,lane,lane,limit).all();
 const items=(r.results||[]).map(x=>({lane:x.lane,ageBand:x.age_band,taskCount:Number(x.task_count||0),averageAgeSeconds:Number(x.average_age_seconds||0),maxAgeSeconds:Number(x.max_age_seconds||0),oldestReadyAt:x.oldest_ready_at==null?null:Number(x.oldest_ready_at)}));
 return {asOf:now,totalDueReady:items.reduce((s,x)=>s+x.taskCount,0),items};
}
