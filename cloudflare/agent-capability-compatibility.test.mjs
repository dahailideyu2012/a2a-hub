import test from "node:test";
import assert from "node:assert/strict";
import {evaluateAgentCapabilityCompatibility as evaluate} from "./agent-capability-compatibility.js";
const base={tenantId:"tenant1",agentId:"agent1",requiredCapabilities:["tasks.read","tasks.write"],optionalCapabilities:["events.read"],advertisedCapabilities:["tasks.read","tasks.write"],minimumVersions:{"tasks.write":"2.1.0"},advertisedVersions:{"tasks.write":"2.2.0"}};
test("accepts required capabilities meeting minimum versions",()=>assert.equal(evaluate(base).compatible,true));
test("reports missing required and optional capabilities separately",()=>{const r=evaluate({...base,advertisedCapabilities:["tasks.read"]});assert.equal(r.reason,"required_capability_missing");assert.deepEqual(r.missingRequired,["tasks.write"]);assert.deepEqual(r.missingOptional,["events.read"]);});
test("rejects a capability version below the declared minimum",()=>assert.equal(evaluate({...base,advertisedVersions:{"tasks.write":"2.0.9"}}).reason,"capability_version_too_old"));
test("fails closed for duplicate, overlapping and malformed inputs",()=>{assert.equal(evaluate({...base,requiredCapabilities:["x","x"]}).reason,"input_invalid");assert.equal(evaluate({...base,optionalCapabilities:["tasks.write"]}).reason,"input_invalid");assert.equal(evaluate({...base,advertisedVersions:{"tasks.write":"2.1"}}).reason,"version_invalid");});
