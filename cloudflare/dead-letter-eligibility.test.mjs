import test from "node:test";
import assert from "node:assert/strict";
import {evaluateDeadLetterEligibility as evaluate} from "./dead-letter-eligibility.js";
const base={tenantId:"tenant1",messageId:"msg1",attempt:2,maxAttempts:4,now:100,expiresAt:500};
test("keeps retryable messages out of dead letter",()=>assert.equal(evaluate(base).reason,"retry_budget_remaining"));
test("allows dead letter for expiry, terminal failure, or exhausted attempts",()=>{assert.equal(evaluate({...base,now:500}).reason,"message_expired");assert.equal(evaluate({...base,terminalFailure:true}).reason,"terminal_failure");assert.equal(evaluate({...base,attempt:4}).reason,"attempts_exhausted");});
test("rejects malformed identifiers, booleans and unsafe counters",()=>{assert.equal(evaluate({...base,tenantId:""}).reason,"input_invalid");assert.equal(evaluate({...base,attempt:true}).reason,"input_invalid");});