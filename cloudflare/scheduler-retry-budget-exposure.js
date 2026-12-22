const LANES=["agent_interconnect","security_permissions","billing_operations","platform_operations","quality_infrastructure"];
function int(v,n,min,max){if(!Number.isSafeInteger(v)||v<min||v>max)throw new RangeError(n+" is invalid");}
export async function getSchedulerRetryBudgetExposure(db,{now=Math.floor(Date.now()/1000),lane=null,limit=20}={}){
 int(now,"now",0,Number.MAX_SAFE_INTEGER);if(lane!==null&&!LANES.includes(lane))throw new TypeError("lane is invalid");int(limit,"limit",1,20);
 const r=await db.prepare("SELECT lane,CASE WHEN max_attempts-attempt_count<=0 THEN 'none_left' WHEN max_attempts-attempt_count=1 THEN 'one_left' WHEN max_attempts-attempt_count=2 THEN 'two_left' ELSE 'three_or_more_left' END AS budget_band,COUNT(*) AS task_count,SUM(CASE WHEN status='ready' THEN 1 ELSE 0 END) AS ready_count,SUM(CASE WHEN status='leased' THEN 1 ELSE 0 END) AS leased_count,MAX(MAX(0,?-updated_at)) AS oldest_update_age_seconds FROM automation_tasks WHERE status IN ('ready','leased') AND (? IS NULL OR lane=?) GROUP BY lane,budget_band ORDER BY lane,CASE budget_band WHEN 'none_left' THEN 1 WHEN 'one_left' THEN 2 WHEN 'two_left' THEN 3 ELSE 4 END LIMIT ?").bind(now,lane,lane,limit).all();
 const items=(r.results||[]).map(x=>({lane:x.lane,budgetBand:x.budget_band,taskCount:Number(x.task_count||0),readyCount:Number(x.ready_count||0),leasedCount:Number(x.leased_count||0),oldestUpdateAgeSeconds:Number(x.oldest_update_age_seconds||0)}));
 return {asOf:now,totalTasks:items.reduce((s,x)=>s+x.taskCount,0),items};
}
