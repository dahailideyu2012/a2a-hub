import test from "node:test";
import assert from "node:assert/strict";
import {evaluateCapabilitySnapshotOrdering as evaluate} from "./agent-capability-snapshot-ordering.js";
const base={tenantId:"tenant1",agentId:"agent1",snapshotVersion:2,storedVersion:1,
 fetchedAt:100,now:120,expiresAt:300,maxAgeMs:100,payloadDigest:"b".repeat(64),storedDigest:"a".repeat(64)};
test("accepts only a fresh, unexpired, monotonically newer snapshot",()=>{
 const result=evaluate(base);
 assert.equal(result.accepted,true); assert.equal(result.nextVersion,2);
 assert.equal(evaluate({...base,snapshotVersion:1,storedVersion:2}).reason,"snapshot_version_stale");
});
test("treats equal version and digest as duplicate but rejects digest conflict",()=>{
 assert.equal(evaluate({...base,snapshotVersion:1,storedVersion:1,payloadDigest:"a".repeat(64)}).reason,"snapshot_unchanged");
 assert.equal(evaluate({...base,snapshotVersion:1,storedVersion:1}).reason,"snapshot_version_conflict");
});
test("fails closed for stale, expired, future and malformed snapshots",()=>{
 assert.equal(evaluate({...base,now:250,maxAgeMs:100}).reason,"input_invalid");
 assert.equal(evaluate({...base,now:300}).reason,"input_invalid");
 assert.equal(evaluate({...base,fetchedAt:121}).reason,"input_invalid");
 assert.equal(evaluate({...base,payloadDigest:"bad"}).reason,"input_invalid");
});
