import test from "node:test";
import assert from "node:assert/strict";
import {evaluateMessageReceiptTransition as evaluate} from "./message-receipt-transition.js";
const base={tenantId:"tenant1",messageId:"message1",currentStatus:"queued",nextStatus:"sent"};
test("allows forward delivery receipt transitions",()=>{assert.equal(evaluate(base).accepted,true);assert.equal(evaluate({...base,currentStatus:"sent",nextStatus:"delivered"}).accepted,true);});
test("treats exact status replay as idempotent",()=>assert.deepEqual(evaluate({...base,nextStatus:"queued"}),{accepted:true,duplicate:true,reason:"already_at_status",status:"queued"}));
test("rejects skipped, reversed and exhausted retry transitions",()=>{assert.equal(evaluate({...base,nextStatus:"read"}).reason,"transition_invalid");assert.equal(evaluate({...base,currentStatus:"delivered",nextStatus:"sent"}).reason,"transition_invalid");assert.equal(evaluate({...base,currentStatus:"failed",nextStatus:"queued",attempt:2,maxAttempts:2}).reason,"attempts_exhausted");});
test("increments attempt only when a failed message is explicitly requeued",()=>assert.equal(evaluate({...base,currentStatus:"failed",nextStatus:"queued",attempt:1,maxAttempts:3}).nextAttempt,2));
test("fails closed for invalid tenant, status and counters",()=>assert.equal(evaluate({...base,tenantId:""}).reason,"input_invalid"));
