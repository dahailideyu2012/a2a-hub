const SHA=/^[a-f0-9]{40}$/i;
const RETRYABLE=new Set(["failure","cancelled"]);
function plain(v){return !!v&&typeof v==="object"&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);}
function integer(v,n,min=1,max=1000000000){if(!Number.isSafeInteger(v)||v<min||v>max)throw new RangeError(n+" is invalid");}
export function classifyCiJobOutcome({expectedHeadSha,headSha,jobId,status,conclusion,attempt=1,maxAttempts=3}={}){
 if(!SHA.test(expectedHeadSha||"")||!SHA.test(headSha||""))return Object.freeze({category:"invalid",retryable:false,reason:"sha_invalid"});
 if(headSha.toLowerCase()!==expectedHeadSha.toLowerCase())return Object.freeze({category:"stale",retryable:false,reason:"head_sha_mismatch"});
 if(!Number.isSafeInteger(jobId)||jobId<=0)return Object.freeze({category:"invalid",retryable:false,reason:"job_id_invalid"});
 integer(attempt,"attempt");integer(maxAttempts,"maxAttempts",1,10);
 if(attempt>maxAttempts)return Object.freeze({category:"invalid",retryable:false,reason:"attempt_exceeds_limit"});
 if(["queued","in_progress","waiting","pending"].includes(status))return Object.freeze({category:"pending",retryable:false,reason:"job_not_completed"});
 if(status!=="completed")return Object.freeze({category:"invalid",retryable:false,reason:"job_status_invalid"});
 if(conclusion==="success")return Object.freeze({category:"success",retryable:false,reason:"job_succeeded"});
 if(!RETRYABLE.has(conclusion))return Object.freeze({category:"non_retryable",retryable:false,reason:"conclusion_not_retryable"});
 if(attempt>=maxAttempts)return Object.freeze({category:"exhausted",retryable:false,reason:"attempt_budget_exhausted"});
 return Object.freeze({category:conclusion,retryable:true,reason:"completed_"+conclusion});
}
export function buildCiRecoveryPlan({expectedHeadSha,jobs,maxAttempts=3}={}){
 if(!Array.isArray(jobs)||jobs.length>1000)throw new TypeError("jobs are invalid");
 if(!SHA.test(expectedHeadSha||""))throw new TypeError("expectedHeadSha is invalid");
 integer(maxAttempts,"maxAttempts",1,10);
 const seen=new Set(),retryJobIds=[],outcomes=[];
 for(const job of jobs){
  if(!plain(job)||!Number.isSafeInteger(job.jobId)||job.jobId<=0)throw new TypeError("job identity is invalid");
  if(seen.has(job.jobId))throw new TypeError("duplicate job ID");seen.add(job.jobId);
  const outcome=classifyCiJobOutcome({...job,expectedHeadSha,maxAttempts});
  outcomes.push(Object.freeze({jobId:job.jobId,category:outcome.category,reason:outcome.reason}));
  if(outcome.retryable)retryJobIds.push(job.jobId);
 }
 return Object.freeze({expectedHeadSha:expectedHeadSha.toLowerCase(),retryJobIds:Object.freeze(retryJobIds),outcomes:Object.freeze(outcomes)});
}