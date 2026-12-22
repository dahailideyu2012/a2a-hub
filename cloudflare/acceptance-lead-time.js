function integer(v,n,min,max){if(!Number.isSafeInteger(v)||v<min||v>max)throw new RangeError(n+" is invalid");}
export async function getAcceptanceLeadTime(db,{from,to,limit=200}={}){
 integer(from,"from",0,Number.MAX_SAFE_INTEGER);integer(to,"to",1,Number.MAX_SAFE_INTEGER);
 if(to<=from||to-from>2592000)throw new RangeError("time window is invalid");
 integer(limit,"limit",1,200);
 const r=await db.prepare("SELECT pr_number,head_sha,base_sha,MIN(checked_at) AS first_checked_at,MAX(checked_at) AS last_checked_at,MIN(CASE WHEN final_status='ACCEPT' THEN accepted_at END) AS accepted_at,MAX(CASE WHEN final_status='REJECTED' THEN 1 ELSE 0 END) AS has_rejection,COUNT(*) AS check_count FROM acceptance_evidence WHERE checked_at>=? AND checked_at<? GROUP BY pr_number,head_sha,base_sha ORDER BY first_checked_at ASC,pr_number ASC,head_sha ASC LIMIT ?").bind(from,to,limit).all();
 const items=(r.results||[]).map(x=>{const accepted=x.accepted_at==null?null:Number(x.accepted_at),first=Number(x.first_checked_at);return {prNumber:Number(x.pr_number),headSha:x.head_sha,baseSha:x.base_sha,firstCheckedAt:first,lastCheckedAt:Number(x.last_checked_at),acceptedAt:accepted,elapsedSeconds:accepted===null?null:Math.max(0,accepted-first),checkCount:Number(x.check_count||0),finalStatus:accepted!==null?"ACCEPT":Number(x.has_rejection)?"REJECTED":"BLOCKED"};});
 return {from,to,groupCount:items.length,acceptedCount:items.filter(x=>x.finalStatus==="ACCEPT").length,items};
}
