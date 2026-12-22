const LANES=["agent_interconnect","security_permissions","billing_operations","platform_operations","quality_infrastructure"];
function int(v,n,min,max){if(!Number.isSafeInteger(v)||v<min||v>max)throw new RangeError(n+" is invalid");}
export async function getSchedulerLaneLeaseCapacity(db,{now=Math.floor(Date.now()/1000),lane=null,limit=5}={}){
 int(now,"now",0,Number.MAX_SAFE_INTEGER);if(lane!==null&&!LANES.includes(lane))throw new TypeError("lane is invalid");int(limit,"limit",1,5);
 const r=await db.prepare("SELECT lane,COUNT(*) AS leased_count,SUM(CASE WHEN lease_expires_at> ? THEN 1 ELSE 0 END) AS active_lease_count,SUM(CASE WHEN lease_expires_at<=? THEN 1 ELSE 0 END) AS expired_lease_count,AVG(MAX(0,?-updated_at)) AS average_lease_age_seconds,MAX(MAX(0,?-updated_at)) AS max_lease_age_seconds,MIN(lease_expires_at) AS next_expiry_at,MAX(lease_expires_at) AS last_expiry_at FROM automation_tasks WHERE status='leased' AND (? IS NULL OR lane=?) GROUP BY lane ORDER BY lane LIMIT ?").bind(now,now,now,now,lane,lane,limit).all();
 const items=(r.results||[]).map(x=>({lane:x.lane,leasedCount:Number(x.leased_count||0),activeLeaseCount:Number(x.active_lease_count||0),expiredLeaseCount:Number(x.expired_lease_count||0),averageLeaseAgeSeconds:Number(x.average_lease_age_seconds||0),maxLeaseAgeSeconds:Number(x.max_lease_age_seconds||0),nextExpiryAt:x.next_expiry_at==null?null:Number(x.next_expiry_at),lastExpiryAt:x.last_expiry_at==null?null:Number(x.last_expiry_at)}));
 return {asOf:now,totalLeased:items.reduce((s,x)=>s+x.leasedCount,0),items};
}
