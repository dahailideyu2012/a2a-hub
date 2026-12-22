const LANES=["agent_interconnect","security_permissions","billing_operations","platform_operations","quality_infrastructure"];
function integer(v,n,min,max){if(!Number.isSafeInteger(v)||v<min||v>max)throw new RangeError(n+" is invalid");}
export async function getSchedulerReadyPriorityPressure(db,{now=Math.floor(Date.now()/1000),lane=null,limit=20}={}){
 integer(now,"now",0,Number.MAX_SAFE_INTEGER);
 if(lane!==null&&!LANES.includes(lane))throw new TypeError("lane is invalid");
 integer(limit,"limit",1,20);
 const r=await db.prepare("SELECT lane,CASE WHEN priority>=80 THEN 'urgent' WHEN priority>=60 THEN 'high' WHEN priority>=30 THEN 'normal' ELSE 'low' END AS priority_band,COUNT(*) AS ready_count,MIN(available_at) AS oldest_available_at,AVG(?-available_at) AS average_ready_age_seconds,MAX(?-available_at) AS max_ready_age_seconds FROM automation_tasks WHERE status='ready' AND available_at<=? AND (? IS NULL OR lane=?) GROUP BY lane,priority_band ORDER BY lane ASC,MIN(priority) DESC LIMIT ?").bind(now,now,now,lane,lane,limit).all();
 const items=(r.results||[]).map(x=>({lane:x.lane,priorityBand:x.priority_band,readyCount:Number(x.ready_count||0),oldestAvailableAt:x.oldest_available_at==null?null:Number(x.oldest_available_at),averageReadyAgeSeconds:Number(x.average_ready_age_seconds||0),maxReadyAgeSeconds:Number(x.max_ready_age_seconds||0)}));
 return {asOf:now,groupCount:items.length,readyTotal:items.reduce((s,x)=>s+x.readyCount,0),items};
}
