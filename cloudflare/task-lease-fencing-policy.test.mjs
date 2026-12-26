import test from "node:test";
import assert from "node:assert/strict";
import {evaluateTaskLeaseFence as evaluate} from "./task-lease-fencing-policy.js";
const base={tenantId:"tenant1",taskId:"task1",leaseOwner:"worker1",expectedOwner:"worker1",leaseToken:"token1",expectedToken:"token1",generation:4,expectedGeneration:4,leaseExpiresAt:500,now:200};
test("authorizes matching active lease and generation",()=>assert.deepEqual(evaluate(base),{authorized:true,reason:"lease_fence_valid",generation:4}));
test("rejects owner, token and generation mismatch",()=>{assert.equal(evaluate({...base,expectedOwner:"worker2"}).reason,"lease_owner_mismatch");assert.equal(evaluate({...base,expectedToken:"token2"}).reason,"lease_owner_mismatch");assert.equal(evaluate({...base,expectedGeneration:3}).reason,"fencing_generation_mismatch");});
test("rejects at exact lease expiry",()=>assert.equal(evaluate({...base,now:500}).reason,"lease_expired"));
test("rejects malformed identities and unsafe counters",()=>{assert.equal(evaluate({...base,tenantId:""}).reason,"input_invalid");assert.equal(evaluate({...base,generation:Number.MAX_SAFE_INTEGER+1}).reason,"input_invalid");});