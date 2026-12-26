import test from "node:test";
import assert from "node:assert/strict";
import {evaluateMessageRetrySchedule as evaluate} from "./message-retry-schedule.js";
const base={tenantId:"tenant1",messageId:"msg1",now:1000,lastAttemptAt:900,deadlineAt:10000,
 attempt:2,maxAttempts:5,baseDelayMs:100,maxDelayMs:500};
test("uses capped exponential backoff and increments the attempt",()=>{
 const result=evaluate(base);
 assert.deepEqual(result,{scheduled:true,reason:"retry_scheduled",retryAt:1200,nextAttempt:3,delayMs:200});
 assert.equal(evaluate({...base,attempt:5}).reason,"attempt_budget_exhausted");
});
test("rejects retry at or beyond the task deadline and non-monotonic times",()=>{
 assert.equal(evaluate({...base,now:9900,deadlineAt:10000}).reason,"retry_after_deadline");
 assert.equal(evaluate({...base,lastAttemptAt:1001}).reason,"input_invalid");
 assert.equal(evaluate({...base,now:10000}).reason,"input_invalid");
});
test("caps large backoff safely and rejects malformed counters",()=>{
 assert.equal(evaluate({...base,attempt:10,maxAttempts:20}).delayMs,500);
 assert.equal(evaluate({...base,attempt:0}).reason,"input_invalid");
 assert.equal(evaluate({...base,baseDelayMs:501}).reason,"input_invalid");
});
