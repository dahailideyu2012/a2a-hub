import test from "node:test";
import assert from "node:assert/strict";
import {evaluateTaskTimeoutRecovery as evaluate} from "./task-timeout-recovery.js";
const base={tenantId:"tenant1",taskId:"task1",status:"running",now:200,leaseExpiresAt:150,deadlineAt:500,attempt:1,maxAttempts:3,recoveryCount:0,maxRecoveries:2};
test("allows recovery only after lease expiry and within both budgets",()=>{
 assert.deepEqual(evaluate(base),{recoverable:true,reason:"recovery_allowed",nextAttempt:2,nextRecoveryCount:1});
});
test("rejects active lease, deadline, cancellation and exhausted budgets",()=>{
 assert.equal(evaluate({...base,now:149}).reason,"lease_still_active");
 assert.equal(evaluate({...base,now:500}).reason,"task_deadline_exceeded");
 assert.equal(evaluate({...base,cancellationRequested:true}).reason,"cancellation_requested");
 assert.equal(evaluate({...base,attempt:3}).reason,"attempt_budget_exhausted");
 assert.equal(evaluate({...base,recoveryCount:2}).reason,"recovery_budget_exhausted");
});
test("never recovers terminal or malformed tasks",()=>{
 assert.equal(evaluate({...base,status:"succeeded"}).reason,"terminal_task");
 assert.equal(evaluate({...base,attempt:true}).reason,"input_invalid");
 assert.equal(evaluate({...base,tenantId:""}).reason,"input_invalid");
});
