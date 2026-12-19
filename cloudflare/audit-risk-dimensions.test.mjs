import test from "node:test";
import assert from "node:assert/strict";
import { getAuditRiskHourly, getAuditActionResourceRiskSummary, getAuditRiskOutcomeSummary } from "./audit-risk-dimensions.js";
import { TOOL_DEFINITIONS } from "./mcp-server.js";
function dbMock(rows = []) { const calls = []; return { calls, prepare(sql) { return { bind(...args) { return { async all() { calls.push({ sql, args }); return { results: rows }; } }; } }; } }; }
test("hourly audit risk is UTC grouped and aggregate-only", async () => {
 const db=dbMock([{hour:"2026-12-20T05:00:00Z",action:"keys.rotate",outcome:"denied",risk_event_count:3,actor_count:2}]);
 const result=await getAuditRiskHourly(db,"tenant-1",{since:100,until:200});
 assert.equal(result.hours[0].hour,"2026-12-20T05:00:00Z"); assert.equal(result.hours[0].actorCount,2);
 assert.deepEqual(db.calls[0].args,["tenant-1",100,200]); assert.ok(db.calls[0].sql.includes("strftime('%Y-%m-%dT%H:00:00Z'"));
 assert.ok(db.calls[0].sql.includes("outcome IN ('denied','failure')")); assert.ok(!db.calls[0].sql.split(" FROM ")[0].includes("resource_id"));
});
test("action/resource risk summary groups safe dimensions only", async () => {
 const db=dbMock([{action:"keys.rotate",resource_type:"api_key",risk_event_count:4,denied_count:3,failure_count:1,actor_count:2,first_occurred_at:10,last_occurred_at:20}]);
 const result=await getAuditActionResourceRiskSummary(db,"tenant-1",{since:10,until:20});
 assert.equal(result.groups[0].resourceType,"api_key"); assert.equal(result.groups[0].actorCount,2);
 assert.deepEqual(db.calls[0].args,["tenant-1",10,20]); assert.ok(db.calls[0].sql.includes("GROUP BY action,resource_type"));
 assert.ok(!db.calls[0].sql.split(" FROM ")[0].includes("resource_id"));
});
test("risk outcome summary aggregates without identifiers", async () => {
 const db=dbMock([{outcome:"denied",risk_event_count:4,actor_count:2,action_count:3,resource_type_count:1,first_occurred_at:10,last_occurred_at:20}]);
 const result=await getAuditRiskOutcomeSummary(db,"tenant-1",{since:10,until:20});
 assert.equal(result.outcomes[0].outcome,"denied"); assert.equal(result.outcomes[0].resourceTypeCount,1);
 assert.deepEqual(db.calls[0].args,["tenant-1",10,20]); assert.ok(db.calls[0].sql.includes("COUNT(DISTINCT resource_type)"));
});
test("invalid tenant and ranges fail before database access", async () => {
 const db=dbMock();
 await assert.rejects(()=>getAuditRiskHourly(db,"bad tenant",{since:0,until:1}),/tenantId/);
 await assert.rejects(()=>getAuditActionResourceRiskSummary(db,"tenant-1",{since:2,until:1}),/range/);
 await assert.rejects(()=>getAuditRiskOutcomeSummary(db,"tenant-1",{since:0,until:367*86400}),/366 days/);
 assert.equal(db.calls.length,0);
});
test("three audit risk tools have strict schemas and unique names", () => {
 const names=["audit.events.risk_hourly","audit.events.action_resource_risk_summary","audit.events.risk_outcome_summary"];
 for(const name of names){const tool=TOOL_DEFINITIONS.find(item=>item.name===name);assert.ok(tool,name);assert.equal(tool.scope,"audit:read");assert.equal(tool.inputSchema.additionalProperties,false);}
 assert.equal(new Set(TOOL_DEFINITIONS.map(item=>item.name)).size,TOOL_DEFINITIONS.length);
});
