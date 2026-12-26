import test from "node:test";
import assert from "node:assert/strict";
import {evaluateApiKeyRotationWindow as evaluate} from "./api-key-rotation-window.js";
const base={tenantId:"tenant1",keyId:"key-old",replacementKeyId:"key-new",currentKeyActive:true,replacementKeyActive:true,replacementNotBefore:100,overlapEndsAt:200,now:150,currentScopes:["read","write"],replacementScopes:["read"]};
test("allows a narrowed-scope replacement during the overlap",()=>{assert.equal(evaluate(base).allowed,true);});
test("rejects scope escalation and inactive or not-yet-active keys",()=>{assert.equal(evaluate({...base,replacementScopes:["admin"]}).reason,"scope_escalation");assert.equal(evaluate({...base,replacementKeyActive:false}).reason,"replacement_not_active");assert.equal(evaluate({...base,now:99}).reason,"replacement_not_active");});
test("rejects an expired window and invalid key identities",()=>{assert.equal(evaluate({...base,now:201}).reason,"rotation_window_expired");assert.equal(evaluate({...base,keyId:"key-new"}).reason,"input_invalid");});
test("rejects duplicate scopes, malformed times and non-array scopes",()=>{assert.equal(evaluate({...base,currentScopes:["read","read"]}).reason,"input_invalid");assert.equal(evaluate({...base,overlapEndsAt:99}).reason,"input_invalid");assert.equal(evaluate({...base,replacementScopes:"read"}).reason,"input_invalid");});
