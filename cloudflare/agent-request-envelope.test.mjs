import test from "node:test";
import assert from "node:assert/strict";
import { createAgentRequestEnvelope, validateAgentResponseEnvelope } from "./agent-request-envelope.js";
const input = { tenantId: "tenant-a", agentId: "agent-a", requestId: "req-1", method: "tasks.send", targetUrl: "https://agent.example/a2a", issuedAt: 100, expiresAt: 200, payload: { taskId: "task-1", metadata: { mode: "fast" } } };
test("creates a bounded request envelope bound to tenant, Agent and HTTPS origin", () => {
  const request = createAgentRequestEnvelope(input);
  assert.equal(request.targetOrigin, "https://agent.example");
  assert.equal(request.payloadBytes, new TextEncoder().encode(JSON.stringify(input.payload)).byteLength);
  assert.equal(Object.isFrozen(request), true);
  assert.equal(Object.isFrozen(request.payload), true);
  assert.equal(Object.isFrozen(request.payload.metadata), true);
});
test("rejects credentials, fragments, non-HTTPS targets and oversized payloads", () => {
  for (const targetUrl of ["http://agent.example", "https://user:pass@agent.example", "https://agent.example/#x"]) {
    assert.throws(() => createAgentRequestEnvelope({ ...input, targetUrl }), /targetUrl/);
  }
  assert.throws(() => createAgentRequestEnvelope({ ...input, payload: { data: "x".repeat(33000) } }), /32 KiB/);
});
test("accepts only a response correlated to the exact request and live window", () => {
  const request = createAgentRequestEnvelope(input);
  const response = { tenantId: "tenant-a", agentId: "agent-a", requestId: "req-1", targetOrigin: "https://agent.example", receivedAt: 150, status: 200, payload: { ok: true } };
  assert.equal(validateAgentResponseEnvelope(request, response, { now: 160 }).valid, true);
  assert.deepEqual(validateAgentResponseEnvelope(request, { ...response, tenantId: "tenant-b" }, { now: 160 }), { valid: false, reason: "correlation_mismatch" });
  assert.deepEqual(validateAgentResponseEnvelope(request, response, { now: 201 }), { valid: false, reason: "request_expired" });
  assert.deepEqual(validateAgentResponseEnvelope(request, { ...response, receivedAt: 161 }, { now: 160 }), { valid: false, reason: "request_expired" });
});
test("rejects malformed response payloads and excessive response size", () => {
  const request = createAgentRequestEnvelope(input);
  const response = { tenantId: "tenant-a", agentId: "agent-a", requestId: "req-1", targetOrigin: "https://agent.example", receivedAt: 150, status: 200, payload: { ok: true } };
  assert.deepEqual(validateAgentResponseEnvelope(request, { ...response, payload: [] }, { now: 160 }), { valid: false, reason: "response_shape_invalid" });
  assert.deepEqual(validateAgentResponseEnvelope(request, { ...response, payload: { data: "x".repeat(40000) } }, { now: 160 }), { valid: false, reason: "response_too_large" });
});
