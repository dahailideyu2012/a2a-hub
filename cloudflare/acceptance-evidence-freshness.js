const STATUSES=["ACCEPT","BLOCKED","REJECTED"];
function int(v,n,min,max){if(!Number.isSafeInteger(v)||v<min||v>max)throw new RangeError(n+" is invalid");}
export async function getAcceptanceEvidenceFreshness(db,{now=Math.floor(Date.now()/1000),maxAgeSeconds=86400,limit=100}={}){
 int(now,"now",0,Number.MAX_SAFE_INTEGER);int(maxAgeSeconds,"maxAgeSeconds",60,2592000);int(limit,"limit",1,100);
 const r=await db.prepare("WITH ranked AS (SELECT pr_number,head_sha,base_sha,python_ci_status,js_ci_status,safety_guard_status,workbuddy_status,checked_at,accepted_at,final_status,ROW_NUMBER() OVER(PARTITION BY pr_number ORDER BY checked_at DESC,id DESC) AS rn FROM acceptance_evidence) SELECT pr_number,head_sha,base_sha,python_ci_status,js_ci_status,safety_guard_status,workbuddy_status,checked_at,accepted_at,final_status,MAX(0,?-checked_at) AS age_seconds,CASE WHEN checked_at>=?-? THEN 1 ELSE 0 END AS is_fresh FROM ranked WHERE rn=1 ORDER BY checked_at DESC,pr_number DESC LIMIT ?").bind(now,now,maxAgeSeconds,limit).all();
 const items=(r.results||[]).map(x=>({prNumber:Number(x.pr_number),headSha:x.head_sha,baseSha:x.base_sha,pythonCiStatus:x.python_ci_status,jsCiStatus:x.js_ci_status,safetyGuardStatus:x.safety_guard_status,workbuddyStatus:x.workbuddy_status,checkedAt:Number(x.checked_at),acceptedAt:x.accepted_at==null?null:Number(x.accepted_at),finalStatus:x.final_status,ageSeconds:Number(x.age_seconds),fresh:Number(x.is_fresh)===1}));
 return {asOf:now,maxAgeSeconds,total:items.length,freshCount:items.filter(x=>x.fresh).length,staleCount:items.filter(x=>!x.fresh).length,items};
}
