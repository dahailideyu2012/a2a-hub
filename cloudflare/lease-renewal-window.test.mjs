import test from "node:test";
import assert from "node:assert/strict";
import {evaluateLeaseRenewalWindow as evaluate} from "./lease-renewal-window.js";
const base={tenantId:"tenant1",taskId:"task1",now:100,leaseExpiresAt:150,taskDeadlineAt:400,maxLeaseUntil:300,extensionMs:100};
test("allows extension bounded by absolute lease ceiling",()=>assert.deepEqual(evaluate(base),{allowed:true,reason:"renewal_allowed",nextExpiresAt:200}));
test("caps extension at task deadline or max lease",()=>assert.equal(evaluate({...base,maxLeaseUntil:175}).nextExpiresAt,175));
test("rejects expired leases, exhausted windows and overflow",()=>{assert.equal(evaluate({...base,now:150}).reason,"lease_expired");assert.equal(evaluate({...base,taskDeadlineAt:150}).reason,"renewal_limit_reached");assert.equal(evaluate({...base,now:Number.MAX_SAFE_INTEGER-2,leaseExpiresAt:Number.MAX_SAFE_INTEGER-1,extensionMs:10}).reason,"expiry_overflow");});
test("rejects malformed identifiers and counters",()=>assert.equal(evaluate({...base,tenantId:""}).reason,"input_invalid"));