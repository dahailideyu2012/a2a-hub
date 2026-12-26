import test from "node:test";
import assert from "node:assert/strict";
import {evaluateMessageOrdering as evaluate} from "./message-ordering-guard.js";
const base={tenantId:"tenant1",streamId:"stream1",messageId:"message2",sequence:2,lastAcceptedSequence:1};
test("accepts exactly the next sequence",()=>{assert.deepEqual(evaluate(base),{accepted:true,reason:"next_in_sequence",nextAcceptedSequence:2});});
test("rejects replay and stale sequence numbers",()=>{assert.equal(evaluate({...base,sequence:1}).reason,"sequence_replay");assert.equal(evaluate({...base,sequence:0}).reason,"input_invalid");});
test("classifies bounded and excessive gaps without accepting them",()=>{assert.equal(evaluate({...base,sequence:3}).reason,"sequence_gap");assert.equal(evaluate({...base,sequence:8,maxGap:2}).reason,"sequence_gap_too_large");});
test("fails closed for malformed identities, unsafe integers and exhausted sequence",()=>{assert.equal(evaluate({...base,streamId:""}).reason,"input_invalid");assert.equal(evaluate({...base,sequence:Number.MAX_SAFE_INTEGER,lastAcceptedSequence:Number.MAX_SAFE_INTEGER}).reason,"sequence_replay");assert.equal(evaluate({...base,sequence:Number.MAX_SAFE_INTEGER-1,lastAcceptedSequence:Number.MAX_SAFE_INTEGER}).reason,"sequence_stale");});
