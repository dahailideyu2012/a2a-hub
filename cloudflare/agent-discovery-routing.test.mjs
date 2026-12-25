import test from "node:test";
import assert from "node:assert/strict";
import { routeAgentCandidates } from "./agent-discovery-routing.js";
const base = { tenantId: "tenant-a", enabled: true, lastSeenAt: 990, skills: ["code.review", "code.write"] };
test("routes only within tenant and requires every requested capability", () => {
  const result = routeAgentCandidates({ tenantId: "tenant-a", requiredSkills: ["code.write", "code.review"], now: 1000, candidates: [
    { ...base, agentId: "agent-a" },
    { ...base, tenantId: "tenant-b", agentId: "agent-b" },
    { ...base, agentId: "agent-c", skills: ["code.write"] }
  ] });
  assert.deepEqual(result.map(x => x.agentId), ["agent-a"]);
});
test("excludes stale, future, negative and disabled agents and sorts ties deterministically", () => {
  const candidates = [
    { ...base, agentId: "z-agent" },
    { ...base, agentId: "a-agent" },
    { ...base, agentId: "stale", lastSeenAt: 1 },
    { ...base, agentId: "future", lastSeenAt: 1001 },
    { ...base, agentId: "negative", lastSeenAt: -1 },
    { ...base, agentId: "disabled", enabled: false }
  ];
  assert.deepEqual(routeAgentCandidates({ tenantId: "tenant-a", requiredSkills: ["code.write"], now: 1000, candidates }).map(x => x.agentId), ["a-agent", "z-agent"]);
});
test("validates bounded routing inputs", () => {
  assert.throws(() => routeAgentCandidates({ tenantId: "bad tenant", requiredSkills: ["x"], candidates: [], now: 1 }), /tenantId/);
  assert.throws(() => routeAgentCandidates({ tenantId: "t", requiredSkills: [], candidates: [], now: 1 }), /must not be empty/);
  assert.throws(() => routeAgentCandidates({ tenantId: "t", requiredSkills: ["x"], candidates: [], now: -1 }), /now/);
});
