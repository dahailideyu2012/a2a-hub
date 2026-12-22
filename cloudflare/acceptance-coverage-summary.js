const FINAL_STATUSES=Object.freeze(["ACCEPT","BLOCKED","REJECTED"]);
const CI_STATUSES=Object.freeze(["success","failure","queued","in_progress","cancelled","missing"]);
const WORKBUDDY_STATUSES=Object.freeze(["accepted","blocked","rejected","pending","missing"]);
function safeStatus(value,allowed){return allowed.includes(value)?value:"missing";}
function count(value){const n=Number(value??0);return Number.isSafeInteger(n)&&n>=0?n:0;}
/** Aggregate the latest append-only acceptance record per PR, without reading evidence details. */
export async function getAcceptanceCoverageSummary(db) {
 const result=await db.prepare("SELECT e.final_status,e.python_ci_status,e.js_ci_status,e.safety_guard_status,e.workbuddy_status,COUNT(*) AS pr_count FROM acceptance_evidence e WHERE NOT EXISTS (SELECT 1 FROM acceptance_evidence newer WHERE newer.pr_number=e.pr_number AND (newer.checked_at>e.checked_at OR (newer.checked_at=e.checked_at AND newer.id>e.id))) GROUP BY e.final_status,e.python_ci_status,e.js_ci_status,e.safety_guard_status,e.workbuddy_status ORDER BY e.final_status,e.python_ci_status,e.js_ci_status,e.safety_guard_status,e.workbuddy_status").all();
 const items=(result.results||[]).map(row=>({
  finalStatus:safeStatus(row.final_status,FINAL_STATUSES),
  pythonCiStatus:safeStatus(row.python_ci_status,CI_STATUSES),
  jsCiStatus:safeStatus(row.js_ci_status,CI_STATUSES),
  safetyGuardStatus:safeStatus(row.safety_guard_status,CI_STATUSES),
  workbuddyStatus:safeStatus(row.workbuddy_status,WORKBUDDY_STATUSES),
  prCount:count(row.pr_count)
 }));
 return {totalPrs:items.reduce((sum,x)=>sum+x.prCount,0),
  acceptedPrs:items.filter(x=>x.finalStatus==="ACCEPT"&&x.pythonCiStatus==="success"&&x.jsCiStatus==="success"&&x.safetyGuardStatus==="success"&&x.workbuddyStatus==="accepted").reduce((sum,x)=>sum+x.prCount,0),
  blockedPrs:items.filter(x=>x.finalStatus==="BLOCKED").reduce((sum,x)=>sum+x.prCount,0),
  rejectedPrs:items.filter(x=>x.finalStatus==="REJECTED").reduce((sum,x)=>sum+x.prCount,0),
  items};
}
export {FINAL_STATUSES,CI_STATUSES,WORKBUDDY_STATUSES};
