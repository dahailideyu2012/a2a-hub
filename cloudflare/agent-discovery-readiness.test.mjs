import test from "node:test";
import assert from "node:assert/strict";
import { evaluateAgentReadiness, rankReadyAgents } from "./agent-discovery-readiness.js";
const base = { tenantId:"tenant-a", agentId:"agent-a", status:"active", heartbeatAt:990, activeTasks:0, maxConcurrentTasks:2 };
test("readiness is tenant-scoped and requires an active fresh heartbeat", () => {
  assert.equal(evaluateAgentReadiness({tenantId:"tenant-a",agent:base,now:1000}).eligible,true);
  assert.equal(evaluateAgentReadiness({tenantId:"tenant-b",agent:base,now:1000}).reason,"tenant_mismatch");
  assert.equal(evaluateAgentReadiness({tenantId:"tenant-a",agent:{...base,status:"disabled"},now:1000}).reason,"agent_inactive");
  assert.equal(evaluateAgentReadiness({tenantId:"tenant-a",agent:{...base,heartbeatAt:1},now:1000}).reason,"heartbeat_stale");
  assert.equal(evaluateAgentReadiness({tenantId:"tenant-a",agent:{...base,heartbeatAt:1001},now:1000}).reason,"heartbeat_stale");
});
test("cooldown and concurrency capacity prevent dispatch", () => {
  assert.equal(evaluateAgentReadiness({tenantId:"tenant-a",agent:{...base,cooldownUntil:1001},now:1000}).reason,"cooldown_active");
  assert.equal(evaluateAgentReadiness({tenantId:"tenant-a",agent:{...base,activeTasks:2},now:1000}).reason,"at_capacity");
});
test("ranking is deterministic and prefers free capacity then freshest heartbeat", () => {
  const out=rankReadyAgents({tenantId:"tenant-a",now:1000,agents:[
    {...base,agentId:"z",activeTasks:0,heartbeatAt:990},
    {...base,agentId:"a",activeTasks:0,heartbeatAt:990},
    {...base,agentId:"busy",activeTasks:1,heartbeatAt:999},
    {...base,agentId:"foreign",tenantId:"tenant-b"}
  ]});
  assert.deepEqual(out.map(x=>x.agentId),["a","z","busy"]);
});
test("bounds invalid inputs and ignores malformed peer snapshots", () => {
  assert.throws(()=>evaluateAgentReadiness({tenantId:"bad tenant",agent:base,now:1}),/tenantId/);
  assert.throws(()=>rankReadyAgents({tenantId:"t",agents:Array(10001),now:1}),/agents/);
  assert.deepEqual(rankReadyAgents({tenantId:"t",agents:[{tenantId:"t",agentId:"bad id"}],now:1}),[]);
});
