import test from "node:test";
import assert from "node:assert/strict";
import { decideLeaseRecovery } from "./lease-recovery-policy.js";
const base={now:100,leaseExpiresAt:90,attempts:0,maxAttempts:5,generation:2,expectedGeneration:2};
test("expired lease produces deterministic bounded retry and generation fence",()=>{assert.deepEqual(decideLeaseRecovery(base),{action:"retry",reason:"lease_expired",retryAt:105,nextAttempt:1,nextGeneration:3,delaySeconds:5});});
test("active lease waits until expiry",()=>{assert.deepEqual(decideLeaseRecovery({...base,leaseExpiresAt:120}),{action:"wait",reason:"lease_active",retryAt:120});});
test("stale generation is ignored before retry decisions",()=>{assert.deepEqual(decideLeaseRecovery({...base,expectedGeneration:1}),{action:"ignore",reason:"stale_generation",retryAt:null});});
test("exhausted attempts dead-letter without retry",()=>{assert.equal(decideLeaseRecovery({...base,attempts:5}).action,"dead_letter");});
test("caps exponential backoff and validates all numeric inputs",()=>{const r=decideLeaseRecovery({...base,attempts:20,maxAttempts:25,baseDelaySeconds:10,maxDelaySeconds:60});assert.ok(r.delaySeconds<=60);for(const bad of [NaN,Infinity,-1,1.5])assert.throws(()=>decideLeaseRecovery({...base,attempts:bad}),/attempts/);});
