import test from "node:test";
import assert from "node:assert/strict";
import {evaluateApiKeyScopeReduction as evaluate} from "./api-key-scope-policy.js";
const currentScopes=["agent:read","task:claim","message:send"];
test("allows exact or narrower scope set in canonical order",()=>{const r=evaluate({currentScopes,requestedScopes:["task:claim","agent:read"]});assert.equal(r.allowed,true);assert.deepEqual(r.effectiveScopes,["agent:read","task:claim"]);assert.deepEqual(r.removedScopes,["message:send"]);});
test("rejects scope escalation and reports added permissions",()=>{const r=evaluate({currentScopes,requestedScopes:["agent:read","admin:write"]});assert.equal(r.reason,"scope_escalation_denied");assert.deepEqual(r.addedScopes,["admin:write"]);});
test("rejects wildcards, malformed, duplicate and oversized scope lists",()=>{assert.equal(evaluate({currentScopes,requestedScopes:["*"]}).reason,"scope_input_invalid");assert.equal(evaluate({currentScopes:["agent:read","agent:read"],requestedScopes:["agent:read"]}).reason,"scope_input_invalid");assert.equal(evaluate({currentScopes,requestedScopes:[" Agent:read "]}).reason,"scope_input_invalid");assert.equal(evaluate({currentScopes,requestedScopes:Array(101).fill("agent:read")}).reason,"scope_input_invalid");});
test("does not mutate caller-owned scope arrays",()=>{const input=[...currentScopes];evaluate({currentScopes:input,requestedScopes:["agent:read"]});assert.deepEqual(input,currentScopes);});
