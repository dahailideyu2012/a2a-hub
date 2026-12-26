import test from "node:test";
import assert from "node:assert/strict";
import {evaluateCapabilitySnapshotFreshness as evaluate} from "./agent-capability-snapshot-freshness.js";
const base={tenantId:"tenant1",agentId:"agent1",revision:3,observedAt:100,expiresAt:500,now:200,maxAgeMs:150};
test("accepts a fresh tenant-bound snapshot",()=>assert.deepEqual(evaluate(base),{usable:true,reason:"snapshot_fresh",ageMs:100,revision:3}));
test("rejects future, expired and over-age snapshots",()=>{assert.equal(evaluate({...base,observedAt:201}).reason,"snapshot_from_future");assert.equal(evaluate({...base,now:500}).reason,"snapshot_expired");assert.equal(evaluate({...base,now:251}).reason,"snapshot_stale");});
test("uses inclusive max-age and expiry boundaries",()=>{assert.equal(evaluate({...base,now:250}).usable,true);assert.equal(evaluate({...base,now:499}).usable,false);});
test("fails closed for invalid identity, revision, interval and unsafe timestamps",()=>{assert.equal(evaluate({...base,tenantId:""}).reason,"input_invalid");assert.equal(evaluate({...base,revision:0}).reason,"input_invalid");assert.equal(evaluate({...base,expiresAt:100}).reason,"input_invalid");assert.equal(evaluate({...base,now:Number.MAX_SAFE_INTEGER+1}).reason,"input_invalid");});