const LANES=["agent_interconnect","security_permissions","billing_operations","platform_operations","quality_infrastructure"];
const STATUSES=["blocked","ready","leased","completed","failed","cancelled"];
function integer(v,n,min,max){if(!Number.isSafeInteger(v)||v<min||v>max)throw new RangeError(n+" is invalid");}
export async function getSchedulerQueueFreshness(db,{now=Math.floor(Date.now()/1000),staleAfterSeconds=900,lane=null}={}){
 integer(now,"now",0,Number.MAX_SAFE_INTEGER);integer(staleAfterSeconds,"staleAfterSeconds",30,604800);
 if(lane!==null&&!LANES.includes(lane))throw new TypeError("lane is invalid");
 const r=await db.prepare("SELECT lane,status,COUNT(*) AS task_count,MIN(CASE WHEN status='ready' THEN available_at END) AS oldest_ready_at,SUM(CASE WHEN status='ready' AND available_at<=? THEN 1 ELSE 0 END) AS stale_ready_count,SUM(CASE WHEN status='leased' AND lease_expires_at<=? THEN 1 ELSE 0 END) AS overdue_lease_count,MIN(CASE WHEN status='leased' THEN lease_expires_at END) AS earliest_lease_expiry FROM automation_tasks WHERE (? IS NULL OR lane=?) GROUP BY lane,status ORDER BY lane ASC,status ASC LIMIT ?").bind(now-staleAfterSeconds,now,lane,lane,LANES.length*STATUSES.length).all();
 const items=(r.results||[]).map(x=>{const oldest=x.oldest_ready_at==null?null:Number(x.oldest_ready_at),expiry=x.earliest_lease_expiry==null?null:Number(x.earliest_lease_expiry),age=x.status==="ready"&&oldest!==null?Math.max(0,now-oldest):null;return {lane:x.lane,status:x.status,taskCount:Number(x.task_count||0),oldestReadyAt:oldest,oldestReadyAgeSeconds:age,staleReadyCount:Number(x.stale_ready_count||0),overdueLeaseCount:Number(x.overdue_lease_count||0),earliestLeaseExpiry:expiry,isStale:age!==null&&age>=staleAfterSeconds};});
 return {asOf:now,staleAfterSeconds,laneCount:new Set(items.map(x=>x.lane)).size,groupCount:items.length,staleReadyTotal:items.reduce((s,x)=>s+x.staleReadyCount,0),overdueLeaseTotal:items.reduce((s,x)=>s+x.overdueLeaseCount,0),items};
}
