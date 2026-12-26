import test from "node:test";
import assert from "node:assert/strict";
import {evaluateTaskLeaseRenewal as evaluate} from "./task-lease-renewal-window.js";
const base={tenantId:"tenant1",taskId:"task1",status:"running",now:950,leaseExpiresAt:1000,
 taskDeadlineAt:1800,renewalLeadMs:100,requestedExtensionMs:500,maxExtensionMs:300,
 renewalCount:0,maxRenewals:2,generation:4,expectedGeneration:4};
test("renews only inside the window and caps the extension",()=>{
 const result=evaluate(base);
 assert.equal(result.renewed,true); assert.equal(result.nextExpiresAt,1250);
 assert.equal(result.nextGeneration,5);
});
test("rejects early, expired, deadline and exhausted renewals",()=>{
 assert.equal(evaluate({...base,now:899}).reason,"renewal_window_not_open");
 assert.equal(evaluate({...base,now:1000}).reason,"lease_expired");
 assert.equal(evaluate({...base,now:1800}).reason,"task_deadline_exceeded");
 assert.equal(evaluate({...base,renewalCount:2}).reason,"renewal_budget_exhausted");
});
test("rejects stale fencing tokens and safe-integer overflow",()=>{
 assert.equal(evaluate({...base,expectedGeneration:3}).reason,"input_invalid");
 assert.equal(evaluate({...base,now:Number.MAX_SAFE_INTEGER-10,leaseExpiresAt:Number.MAX_SAFE_INTEGER-5,
  taskDeadlineAt:Number.MAX_SAFE_INTEGER,renewalLeadMs:20,requestedExtensionMs:20,maxExtensionMs:20}).reason,"timestamp_overflow");
});
