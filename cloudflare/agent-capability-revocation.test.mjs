import test from "node:test";
import assert from "node:assert/strict";
import {evaluateCapabilityRevocation as evaluate} from "./agent-capability-revocation.js";
const base={tenantId:"tenant1",agentId:"agent1",capability:"task.execute",capabilityRevision:4,revocationRevision:5,revokedAt:20,observedAt:21,now:22};
test("denies a newer observed revocation",()=>{assert.equal(evaluate(base).reason,"capability_revoked");});
test("allows a snapshot when no newer revocation exists",()=>{assert.equal(evaluate({...base,revocationRevision:3}).allowed,true);});
test("rejects conflicting revisions and future timestamps",()=>{assert.equal(evaluate({...base,revocationRevision:4}).reason,"revision_conflict");assert.equal(evaluate({...base,revokedAt:23}).reason,"future_timestamp");});
test("fails closed for malformed identity, capability and timestamps",()=>{for(const patch of [{tenantId:""},{capability:"bad capability"},{capabilityRevision:-1},{observedAt:23,now:22},{revokedAt:22,observedAt:21}])assert.equal(evaluate({...base,...patch}).allowed,false);});
