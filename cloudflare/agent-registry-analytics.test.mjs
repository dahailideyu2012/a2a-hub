import test from "node:test";
import assert from "node:assert/strict";
import {getAgentRegistryStatusSummary,getAgentRegistryCreatedDaily,getAgentRegistryActivityDaily,getAgentRegistryEndpointCoverage,getAgentRegistryAgeSummary,getAgentRegistryLastUpdateAgeSummary,getAgentRegistryEndpointCoverageDaily} from "./agent-registry-analytics.js";
function dbMock(rows=[]){const calls=[];return {calls,prepare(sql){return {bind(...args){return {async all(){calls.push({sql,args});return {results:rows};}};}};}};}
test("Agent registry status summary is tenant-bound and excludes endpoint and capability material",async()=>{
 const db=dbMock([{status:"active",protocol:"a2a",agent_count:2,first_created_at:10,last_updated_at:30}]);
 const result=await getAgentRegistryStatusSummary(db,"tenant-1");
 assert.deepEqual(result.groups,[{status:"active",protocol:"a2a",agentCount:2,firstCreatedAt:10,lastUpdatedAt:30}]);
 assert.deepEqual(db.calls[0].args,["tenant-1"]);
 assert.match(db.calls[0].sql,/WHERE tenant_id=\?/);
 assert.doesNotMatch(db.calls[0].sql,/endpoint|capabilities_json|external_id|display_name/i);
});
test("Agent registry creation daily uses UTC and half-open bounded range",async()=>{
 const db=dbMock([{day:"2026-12-19",status:"pending",protocol:"a2a",agent_count:3}]);
 const result=await getAgentRegistryCreatedDaily(db,"tenant-1",{since:100,until:200});
 assert.deepEqual(result.days,[{day:"2026-12-19",status:"pending",protocol:"a2a",agentCount:3}]);
 assert.deepEqual(db.calls[0].args,["tenant-1",100,200]);
 assert.match(db.calls[0].sql,/created_at>=\? AND created_at</);
});
test("Agent registry activity daily groups by updated UTC day",async()=>{
 const db=dbMock([{day:"2026-12-19",status:"active",protocol:"a2a",agent_count:1}]);
 const result=await getAgentRegistryActivityDaily(db,"tenant-1",{since:100,until:200});
 assert.equal(result.days[0].agentCount,1);
 assert.match(db.calls[0].sql,/updated_at>=\? AND updated_at</);
});
test("Agent registry analytics reject invalid tenant and ranges before DB",async()=>{
 const db=dbMock();
 await assert.rejects(()=>getAgentRegistryStatusSummary(db,"bad tenant"),/tenantId/);
 await assert.rejects(()=>getAgentRegistryCreatedDaily(db,"tenant-1",{since:2,until:1}),/range/);
 await assert.rejects(()=>getAgentRegistryActivityDaily(db,"tenant-1",{since:0,until:367*86400}),/366 days/);
 assert.equal(db.calls.length,0);
});

test("Agent endpoint coverage is tenant-bound and returns counts only",async()=>{
 const db=dbMock([{status:"active",protocol:"a2a",agent_count:3,configured_count:2,missing_count:1}]);
 const result=await getAgentRegistryEndpointCoverage(db,"tenant-1");
 assert.deepEqual(result.groups,[{status:"active",protocol:"a2a",agentCount:3,endpointConfiguredCount:2,endpointMissingCount:1}]);
 assert.deepEqual(db.calls[0].args,["tenant-1"]);
 assert.match(db.calls[0].sql,/WHERE tenant_id=\?/);
 assert.match(db.calls[0].sql,/endpoint IS NOT NULL/);
 assert.doesNotMatch(db.calls[0].sql.split(" FROM ")[0],/(^|,)\\s*endpoint\\b/i);
 const bad=dbMock();
 await assert.rejects(()=>getAgentRegistryEndpointCoverage(bad,"bad tenant"),/tenantId/);
 assert.equal(bad.calls.length,0);
});

test("Agent registration age summary uses deterministic UTC-second thresholds and tenant fence",async()=>{
 const db=dbMock([{status:"active",protocol:"a2a",age_bucket:"1-7d",agent_count:2,first_created_at:100,last_created_at:200}]);
 const result=await getAgentRegistryAgeSummary(db,"tenant-1",{asOf:30*86400});
 assert.deepEqual(result.groups,[{status:"active",protocol:"a2a",ageBucket:"1-7d",agentCount:2,firstCreatedAt:100,lastCreatedAt:200}]);
 assert.deepEqual(db.calls[0].args,[29*86400,23*86400,0,"tenant-1",30*86400]);
 assert.match(db.calls[0].sql,/WHERE tenant_id=\? AND created_at<=\?/);
 const bad=dbMock(); await assert.rejects(()=>getAgentRegistryAgeSummary(bad,"tenant-1",{asOf:10}),/asOf/); assert.equal(bad.calls.length,0);
});
test("Agent last-update age summary is explicitly record-update age and tenant-bound",async()=>{
 const db=dbMock([{status:"active",protocol:"a2a",update_age_bucket:"30d+",agent_count:1,first_updated_at:1,last_updated_at:2}]);
 const result=await getAgentRegistryLastUpdateAgeSummary(db,"tenant-1",{asOf:30*86400});
 assert.equal(result.groups[0].updateAgeBucket,"30d+"); assert.deepEqual(db.calls[0].args,[29*86400,23*86400,0,"tenant-1",30*86400]);
 assert.match(db.calls[0].sql,/updated_at<=\?/);
});
test("Agent endpoint coverage daily measures registration cohorts with bounded half-open ranges",async()=>{
 const db=dbMock([{day:"2026-12-19",status:"active",protocol:"a2a",agent_count:3,configured_count:2,missing_count:1}]);
 const result=await getAgentRegistryEndpointCoverageDaily(db,"tenant-1",{since:100,until:200});
 assert.deepEqual(result.days,[{day:"2026-12-19",status:"active",protocol:"a2a",agentCount:3,endpointConfiguredCount:2,endpointMissingCount:1}]);
 assert.deepEqual(db.calls[0].args,["tenant-1",100,200]); assert.match(db.calls[0].sql,/created_at>=\? AND created_at<\?/);
 assert.doesNotMatch(db.calls[0].sql.split(" FROM ")[0],/(^|,)\\s*endpoint\\b/i);
 const bad=dbMock(); await assert.rejects(()=>getAgentRegistryEndpointCoverageDaily(bad,"tenant-1",{since:0,until:367*86400}),/366 days/); assert.equal(bad.calls.length,0);
});
