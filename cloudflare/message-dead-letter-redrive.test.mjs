import test from "node:test";
import assert from "node:assert/strict";
import {evaluateDeadLetterRedrive as evaluate} from "./message-dead-letter-redrive.js";
const base={tenantId:"tenant1",messageId:"msg1",status:"dead_letter",attempts:2,maxAttempts:4,redriveCount:1,maxRedrives:3,failedAt:100,redriveAfter:150,expiresAt:500,now:200};
test("allows redrive inside budget and before expiry",()=>assert.deepEqual(evaluate(base),{eligible:true,reason:"redrive_allowed",nextAttempt:3,nextRedriveCount:2}));
test("blocks backoff, expiry and exhausted budgets",()=>{assert.equal(evaluate({...base,now:149}).reason,"redrive_backoff_active");assert.equal(evaluate({...base,now:500}).reason,"message_expired");assert.equal(evaluate({...base,attempts:4}).reason,"attempts_exhausted");assert.equal(evaluate({...base,redriveCount:3}).reason,"redrive_budget_exhausted");});
test("only dead-letter status may be redriven",()=>assert.equal(evaluate({...base,status:"delivered"}).reason,"status_not_redrivable"));
test("fails closed for malformed ids, counters and timestamp ordering",()=>{assert.equal(evaluate({...base,messageId:""}).reason,"input_invalid");assert.equal(evaluate({...base,attempts:0}).reason,"input_invalid");assert.equal(evaluate({...base,redriveAfter:99}).reason,"input_invalid");assert.equal(evaluate({...base,now:99}).reason,"input_invalid");});