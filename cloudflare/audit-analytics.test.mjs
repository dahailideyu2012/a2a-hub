import test from "node:test";
import assert from "node:assert/strict";
import {getAuditActorOutcomeDaily,getAuditResourceTypeDaily,getAuditFailureAgeSummary} from "./audit-analytics.js";
import {TOOL_DEFINITIONS} from "./mcp-server.js";
function dbMock(rows=[]){const calls=[];return {calls,prepare(sql){return {bind(...args){return {async all(){calls.push({sql,args});return {results:rows};}};}};}};}
test("audit outcome daily is tenant-bound, UTC grouped and half-open",async()=>{
 const db=dbMock([{day:"2026-12-19",outcome:"denied",event_count:2}]);
 const result=await getAuditActorOutcomeDaily(db,"tenant-1",{since:100,until:200});
 assert.deepEqual(result.days,[{day:"2026-12-19",outcome:"denied",eventCount:2}]);
 assert.deepEqual(db.calls[0].args,["tenant-1",100,200]);
 assert.match(db.calls[0].sql,/strftime\('%Y-%m-%d',occurred_at,'unixepoch'\)/);
 assert.match(db.calls[0].sql,/occurred_at>=\? AND occurred_at</);
 assert.doesNotMatch(db.calls[0].sql,/metadata_json|resource_id|actor_key_id/);
});
test("audit resource daily groups only safe resource type and outcome aggregates",async()=>{
 const db=dbMock([{day:"2026-12-19",resource_type:"api_key",outcome:"success",event_count:3}]);
 const result=await getAuditResourceTypeDaily(db,"tenant-1",{since:10,until:20});
 assert.equal(result.days[0].resourceType,"api_key");
 assert.deepEqual(db.calls[0].args,["tenant-1",10,20]);
 assert.doesNotMatch(db.calls[0].sql,/resource_id|metadata_json|actor_key_id/);
});
test("audit failure age summary uses server asOf, deterministic buckets and excludes success",async()=>{
 const db=dbMock([{outcome:"failure",age_bucket:"1-24h",event_count:4,first_occurred_at:10,last_occurred_at:20}]);
 const result=await getAuditFailureAgeSummary(db,"tenant-1",{asOf:800000});
 assert.equal(result.groups[0].ageBucket,"1-24h");
 assert.deepEqual(db.calls[0].args,[796400,713600,195200,"tenant-1",800000]);
 assert.match(db.calls[0].sql,/outcome IN \('denied','failure'\)/);
 assert.match(db.calls[0].sql,/ORDER BY outcome ASC,CASE age_bucket/);
});
test("audit analytics reject invalid tenant, range and asOf before database access",async()=>{
 const db=dbMock();
 await assert.rejects(()=>getAuditActorOutcomeDaily(db,"bad tenant",{since:0,until:1}),/tenantId/);
 await assert.rejects(()=>getAuditResourceTypeDaily(db,"tenant-1",{since:2,until:1}),/range/);
 await assert.rejects(()=>getAuditActorOutcomeDaily(db,"tenant-1",{since:0,until:367*86400}),/366 days/);
 await assert.rejects(()=>getAuditFailureAgeSummary(db,"tenant-1",{asOf:7*86400-1}),/7 days/);
 assert.equal(db.calls.length,0);
});
test("all three audit analytics tools are registered with audit:read scope",()=>{
 const names=["audit.events.outcome_daily","audit.events.resource_type_daily","audit.events.failure_age_summary"];
 for(const name of names){const tool=TOOL_DEFINITIONS.find(x=>x.name===name);assert.ok(tool,name);assert.equal(tool.scope,"audit:read");}
 assert.equal(new Set(TOOL_DEFINITIONS.map(x=>x.name)).size,TOOL_DEFINITIONS.length);
});
