const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
function plain(v){if(!v||typeof v!=="object"||Array.isArray(v))return false;const p=Object.getPrototypeOf(v);return p===Object.prototype||p===null;}
function int(v,min=0,max=Number.MAX_SAFE_INTEGER){return Number.isSafeInteger(v)&&v>=min&&v<=max;}
function deny(reason){return {allowed:false,reason};}
export function evaluateTaskClaimEligibility({task,worker,dependencies=[],lease=null,now}={}){
 if(!plain(task)||!plain(worker)||!int(now)||!Array.isArray(dependencies)||dependencies.length>100)return deny("input_invalid");
 if(typeof task.taskId!=="string"||!ID.test(task.taskId)||typeof task.tenantId!=="string"||!ID.test(task.tenantId)||
    typeof worker.workerId!=="string"||!ID.test(worker.workerId)||typeof worker.tenantId!=="string"||!ID.test(worker.tenantId)||worker.enabled!==true)return deny("identity_or_worker_invalid");
 if(task.tenantId!==worker.tenantId)return deny("tenant_mismatch");
 if(task.status!=="ready")return deny("task_not_ready");
 if(!int(task.availableAt)||task.availableAt>now)return deny("task_not_available");
 if(!int(task.attemptCount,0,1000000)||!int(task.maxAttempts,1,1000000)||task.attemptCount>=task.maxAttempts)return deny("attempt_budget_exhausted");
 if(!int(task.claimGeneration,0,Number.MAX_SAFE_INTEGER-1))return deny("claim_generation_invalid");
 for(const d of dependencies){if(!plain(d)||d.tenantId!==task.tenantId||typeof d.taskId!=="string"||!ID.test(d.taskId)||d.status!=="completed")return deny("dependency_not_satisfied");}
 if(lease!==null){if(!plain(lease)||!int(lease.expiresAt)||!int(lease.generation,1))return deny("lease_invalid");if(lease.expiresAt>now)return deny("lease_still_active");if(lease.generation!==task.claimGeneration)return deny("lease_generation_mismatch");}
 return {allowed:true,reason:"claim_eligible",taskId:task.taskId,tenantId:task.tenantId,workerId:worker.workerId,nextAttempt:task.attemptCount+1,nextGeneration:task.claimGeneration+1};
}
