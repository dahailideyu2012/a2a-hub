const LANES=["agent_interconnect","security_permissions","billing_operations","platform_operations","quality_infrastructure"];
function integer(v,n){if(!Number.isSafeInteger(v)||v<0)throw new RangeError(n+" is invalid");}
export async function getSchedulerBlockerAge(db,{now=Math.floor(Date.now()/1000),lane=null,limit=20}={}){
 integer(now,"now");if(lane!==null&&!LANES.includes(lane))throw new TypeError("lane is invalid");
 if(!Number.isSafeInteger(limit)||limit<1||limit>20)throw new RangeError("limit is invalid");
 const r=await db.prepare("SELECT lane,CASE WHEN created_at>=?-3600 THEN 'under_1h' WHEN created_at>=?-86400 THEN '1h_to_24h' WHEN created_at>=?-604800 THEN '1d_to_7d' ELSE 'over_7d' END AS age_band,COUNT(*) AS blocked_count,MIN(created_at) AS oldest_blocked_at,SUM(json_array_length(dependency_keys_json)) AS dependency_edge_count FROM automation_tasks WHERE status='blocked' AND (? IS NULL OR lane=?) GROUP BY lane,age_band ORDER BY lane ASC,CASE age_band WHEN 'under_1h' THEN 0 WHEN '1h_to_24h' THEN 1 WHEN '1d_to_7d' THEN 2 ELSE 3 END LIMIT ?").bind(now,now,now,lane,lane,limit).all();
 const items=(r.results||[]).map(x=>({lane:x.lane,ageBand:x.age_band,blockedCount:Number(x.blocked_count||0),oldestBlockedAt:x.oldest_blocked_at==null?null:Number(x.oldest_blocked_at),oldestBlockedAgeSeconds:x.oldest_blocked_at==null?null:Math.max(0,now-Number(x.oldest_blocked_at)),dependencyEdgeCount:Number(x.dependency_edge_count||0)}));
 return {asOf:now,groupCount:items.length,blockedTotal:items.reduce((s,x)=>s+x.blockedCount,0),dependencyEdgeTotal:items.reduce((s,x)=>s+x.dependencyEdgeCount,0),items};
}
