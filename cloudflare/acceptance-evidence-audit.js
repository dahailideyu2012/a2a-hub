const CI_STATUSES=Object.freeze(["success","failure","queued","in_progress","cancelled","missing"]);
const WORKBUDDY_STATUSES=Object.freeze(["accepted","blocked","rejected","pending","missing"]);
const FINAL_STATUSES=Object.freeze(["ACCEPT","BLOCKED","REJECTED"]);
const MAX_LIMIT=200;
function validate({afterCheckedAt,afterId,limit,prNumber}) {
 if(!Number.isSafeInteger(afterCheckedAt)||afterCheckedAt<0) throw new RangeError("afterCheckedAt is invalid");
 if(!Number.isSafeInteger(afterId)||afterId<0) throw new RangeError("afterId is invalid");
 if(!Number.isInteger(limit)||limit<1||limit>MAX_LIMIT) throw new RangeError("limit is invalid");
 if(prNumber!=null&&(!Number.isSafeInteger(prNumber)||prNumber<1)) throw new RangeError("prNumber is invalid");
}
function status(value,allowed){return allowed.includes(value)?value:"missing";}
/** Read exact-head evidence metadata without loading details_json or comment identifiers. */
export async function listAcceptanceEvidenceAudit(db,{afterCheckedAt=0,afterId=0,limit=50,prNumber=null}={}) {
 validate({afterCheckedAt,afterId,limit,prNumber});
 const result=await db.prepare("SELECT id,pr_number,head_sha,base_sha,python_ci_status,js_ci_status,safety_guard_status,workbuddy_status,checked_at,accepted_at,final_status FROM acceptance_evidence WHERE (checked_at>? OR (checked_at=? AND id>?)) AND (? IS NULL OR pr_number=?) ORDER BY checked_at ASC,id ASC LIMIT ?")
 .bind(afterCheckedAt,afterCheckedAt,afterId,prNumber??null,prNumber??null,limit+1).all();
 const rows=result.results||[],hasMore=rows.length>limit,page=rows.slice(0,limit);
 const items=page.map(row=>({id:Number(row.id),prNumber:Number(row.pr_number),headSha:row.head_sha,baseSha:row.base_sha,
  pythonCiStatus:status(row.python_ci_status,CI_STATUSES),jsCiStatus:status(row.js_ci_status,CI_STATUSES),
  safetyGuardStatus:status(row.safety_guard_status,CI_STATUSES),workbuddyStatus:status(row.workbuddy_status,WORKBUDDY_STATUSES),
  checkedAt:Number(row.checked_at),acceptedAt:row.accepted_at==null?null:Number(row.accepted_at),finalStatus:status(row.final_status,FINAL_STATUSES)}))
  .filter(x=>Number.isSafeInteger(x.id)&&x.id>0&&Number.isSafeInteger(x.prNumber)&&x.prNumber>0);
 const last=items[items.length-1];
 return {items,limit,hasMore,nextCursor:hasMore&&last?{checkedAt:last.checkedAt,id:last.id}:null};
}
export {CI_STATUSES,WORKBUDDY_STATUSES,FINAL_STATUSES,MAX_LIMIT};
