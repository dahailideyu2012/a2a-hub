import test from "node:test";
import assert from "node:assert/strict";
import {planMessageDeliveryRetry as plan} from "./message-delivery-retry.js";
const base={messageId:"message1",outcome:"retryable_failure",attempt:1,maxAttempts:4,now:100};
test("plans deterministic bounded retry with stable timestamp",()=>{const a=plan(base),b=plan(base);assert.equal(a.action,"retry");assert.deepEqual(a,b);assert.equal(a.nextAttempt,2);assert.ok(a.retryAt>100);});
test("honors retry-after without exceeding configured cap",()=>{const r=plan({...base,retryAfterSeconds:10,maxDelaySeconds:50});assert.ok(r.delaySeconds>=10);assert.equal(plan({...base,retryAfterSeconds:100,maxDelaySeconds:50}).reason,"retry_after_exceeds_policy");assert.equal(plan({...base,retryAfterSeconds:86401}).reason,"policy_input_invalid");});
test("acknowledges success and dead-letters permanent or exhausted failures",()=>{assert.equal(plan({...base,outcome:"delivered"}).action,"ack");assert.equal(plan({...base,outcome:"permanent_failure"}).action,"dead_letter");assert.equal(plan({...base,attempt:4}).reason,"attempt_budget_exhausted");});
test("rejects malformed input and unsafe retry timestamps",()=>{assert.equal(plan({...base,messageId:" "}).reason,"input_invalid");assert.equal(plan({...base,attempt:0}).reason,"policy_input_invalid");assert.equal(plan({...base,now:Number.MAX_SAFE_INTEGER}).reason,"retry_timestamp_overflow");});
