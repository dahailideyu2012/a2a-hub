import test from "node:test";
import assert from "node:assert/strict";
import { evaluateSchedulerLeaseRenewal, authorizeSchedulerLeaseCompletion } from "./scheduler-lease-renewal.js";
const lease={status:"leased",owner:"runner-a",token:"token-a",generation:4,expectedOwner:"runner-a",expectedToken:"token-a",expectedGeneration:4,leaseExpiresAt:200,now:100};
test("renews only the exact live lease and advances its fencing generation",()=>{
 assert.deepEqual(evaluateSchedulerLeaseRenewal({...lease,extensionSeconds:60}),{allowed:true,reason:"renew",leaseExpiresAt:260,nextGeneration:5});
});
test("rejects stale owner, token, generation and expired leases",()=>{
 assert.equal(evaluateSchedulerLeaseRenewal({...lease,owner:"runner-b",extensionSeconds:30}).reason,"lease_owner_or_token_mismatch");
 assert.equal(evaluateSchedulerLeaseRenewal({...lease,generation:3,extensionSeconds:30}).reason,"generation_mismatch");
 assert.equal(evaluateSchedulerLeaseRenewal({...lease,leaseExpiresAt:100,extensionSeconds:30}).reason,"lease_expired");
});
test("caps renewal horizon and rejects invalid extension policy",()=>{
 assert.equal(evaluateSchedulerLeaseRenewal({...lease,leaseExpiresAt:1000,now:100,extensionSeconds:30,maxLeaseSeconds:900}).reason,"maximum_lease_horizon_reached");
 assert.equal(evaluateSchedulerLeaseRenewal({...lease,extensionSeconds:301}).reason,"extension_exceeds_policy");
});
test("completion authorization requires the current live fencing tuple",()=>{
 assert.deepEqual(authorizeSchedulerLeaseCompletion(lease),{allowed:true,reason:"current_lease_owner"});
 assert.equal(authorizeSchedulerLeaseCompletion({...lease,token:"old"}).reason,"lease_owner_or_token_mismatch");
 assert.equal(authorizeSchedulerLeaseCompletion({...lease,now:201}).reason,"lease_expired");
});
