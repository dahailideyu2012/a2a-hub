import test from "node:test";
import assert from "node:assert/strict";
import {evaluateSchedulerTenantAdmission as evaluate} from "./scheduler-tenant-admission.js";
const base={tenantId:"tenant1",queueDepth:5,maxQueueDepth:10,tenantQueued:2,tenantQueueLimit:4,
 activeCount:3,maxConcurrent:3};
test("admits directly when execution capacity is available",()=>{
 assert.equal(evaluate({...base,activeCount:2}).placement,"execute");
});
test("queues only while both global and tenant limits have room",()=>{
 assert.equal(evaluate(base).placement,"queue");
 assert.equal(evaluate({...base,queueDepth:10}).reason,"global_queue_capacity_exhausted");
 assert.equal(evaluate({...base,tenantQueued:4}).reason,"tenant_queue_quota_exhausted");
});
test("fails closed for malformed identities and impossible capacity snapshots",()=>{
 assert.equal(evaluate({...base,tenantId:"../x"}).reason,"input_invalid");
 assert.equal(evaluate({...base,activeCount:4}).reason,"input_invalid");
 assert.equal(evaluate({...base,maxQueueDepth:0}).reason,"input_invalid");
});
