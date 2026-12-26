import test from "node:test";
import assert from "node:assert/strict";
import {evaluateTaskRetryEligibility as evaluate} from "./task-retry-eligibility.js";
const base={taskId:"task1",tenantId:"tenant1",attempt:2,maxAttempts:4,now:100,nextRetryAt:90,deadlineAt:500};
test("allows retry when attempt, deadline, lease and backoff gates pass",()=>assert.deepEqual(evaluate(base),{eligible:true,reason:"retry_allowed",nextAttempt:3,retryAt:100}));
test("blocks active lease and backoff windows",()=>{assert.equal(evaluate({...base,leaseExpiresAt:150}).reason,"lease_active");assert.equal(evaluate({...base,nextRetryAt:120}).reason,"backoff_active");});
test("blocks non-retryable, exhausted and expired tasks",()=>{assert.equal(evaluate({...base,retryable:false}).reason,"not_retryable");assert.equal(evaluate({...base,attempt:4}).reason,"attempts_exhausted");assert.equal(evaluate({...base,now:500}).reason,"deadline_exceeded");});
test("rejects malformed and unsafe counters or timestamps",()=>{assert.equal(evaluate({...base,attempt:0}).reason,"input_invalid");assert.equal(evaluate({...base,maxAttempts:Number.MAX_SAFE_INTEGER+1}).reason,"input_invalid");assert.equal(evaluate({...base,leaseExpiresAt:-1}).reason,"input_invalid");});
