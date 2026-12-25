import test from "node:test";
import assert from "node:assert/strict";
import { evaluateRemoteAgentRegistrationTransition as evaluate } from "./remote-agent-registration-lifecycle.js";
const first = {tenantId:"t1",agentId:"a1",generation:1,status:"pending",observedAt:10,expiresAt:100};
const next = {...first,generation:2,status:"active",observedAt:20,expiresAt:110};
test("creates pending registration and permits next activation generation", () => {
  assert.equal(evaluate({incoming:first,now:20}).reason,"registration_created");
  assert.equal(evaluate({current:first,incoming:next,now:20}).reason,"registration_advanced");
});
test("accepts exact replay and rejects stale, conflicting and skipped generations", () => {
  assert.equal(evaluate({current:first,incoming:first,now:20}).idempotent,true);
  assert.equal(evaluate({current:next,incoming:first,now:20}).reason,"stale_generation");
  assert.equal(evaluate({current:first,incoming:{...first,status:"disabled"},now:20}).reason,"generation_conflict");
  assert.equal(evaluate({current:first,incoming:{...next,generation:3},now:20}).reason,"generation_gap");
});
test("revocation is terminal and disabled reactivation is explicit", () => {
  const disabled={...next,status:"disabled"}, revoked={...next,status:"revoked"};
  assert.equal(evaluate({current:disabled,incoming:{...next,generation:3},now:20}).reason,"status_transition_denied");
  assert.equal(evaluate({current:disabled,incoming:{...next,generation:3,reactivate:true},now:20}).accepted,true);
  assert.equal(evaluate({current:revoked,incoming:{...next,generation:3},now:20}).reason,"registration_revoked_terminal");
});
test("rejects identity, expiry, future time, malformed and excessive TTL", () => {
  assert.equal(evaluate({current:first,incoming:{...next,tenantId:"other"},now:20}).reason,"registration_identity_mismatch");
  assert.equal(evaluate({incoming:{...first,expiresAt:20},now:20}).reason,"registration_expired");
  assert.equal(evaluate({incoming:{...first,observedAt:100,expiresAt:200},now:20}).reason,"registration_from_future");
  assert.equal(evaluate({incoming:{...first,expiresAt:90000},now:20}).reason,"registration_ttl_exceeds_policy");
  assert.equal(evaluate({incoming:{...first,extra:true},now:20}).reason,"registration_invalid");
});
