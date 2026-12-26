import test from "node:test";
import assert from "node:assert/strict";
import {evaluateDeliveryReceiptTransition as evaluate} from "./delivery-receipt-transition.js";
const base={tenantId:"tenant1",messageId:"msg1",receiptId:"receipt1",currentState:"pending",outcome:"delivered",attempt:1,maxAttempts:3};
test("applies delivery and retryable receipt transitions",()=>{
 assert.equal(evaluate(base).nextState,"delivered");
 assert.equal(evaluate({...base,outcome:"retryable_failure"}).nextState,"retryable_failure");
 assert.equal(evaluate({...base,outcome:"retryable_failure",attempt:3}).nextState,"dead_letter");
});
test("treats same receipt idempotently and rejects conflicting reuse",()=>{
 assert.equal(evaluate({...base,currentState:"delivered",lastReceiptId:"receipt1",lastOutcome:"delivered"}).reason,"duplicate_receipt");
 assert.equal(evaluate({...base,currentState:"delivered",lastReceiptId:"receipt1",lastOutcome:"permanent_failure"}).reason,"receipt_id_conflict");
});
test("rejects transitions from terminal states and malformed input",()=>{
 assert.equal(evaluate({...base,currentState:"permanent_failure",receiptId:"receipt2"}).reason,"terminal_state");
 assert.equal(evaluate({...base,attempt:true}).reason,"input_invalid");
 assert.equal(evaluate({...base,tenantId:"../other"}).reason,"input_invalid");
});
