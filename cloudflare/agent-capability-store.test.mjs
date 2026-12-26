import test from "node:test";
import assert from "node:assert/strict";
import {persistAgentCapabilityRevision,getAgentCapabilityRevision} from "./agent-capability-store.js";
function db({changes=1,latest=null,agent={status:"active"}}={}) {
 const calls=[];
 return {calls,async batch(stmts){calls.push(...stmts.map(s=>({sql:s.sql,args:s.args})));return [{meta:{changes}},{meta:{changes}}];},
  prepare(sql){return {sql,bind(...args){return {sql,args,async first(){calls.push({sql,args});return sql.startsWith("SELECT revision,digest")?latest:agent;}};}};}
 };
}
const input={tenantId:"tenant-1",agentId:"agent-1",revision:2,digest:"a".repeat(64),capabilities:{messages:true},observedAt:10,expiresAt:100,now:20};
test("persists a revision and advances the current snapshot in one D1 batch",async()=>{const d=db();assert.deepEqual(await persistAgentCapabilityRevision(d,input),{status:"stored",revision:2,digest:input.digest});assert.equal(d.calls.length,2);assert.match(d.calls[0].sql,/NOT EXISTS/);assert.match(d.calls[1].sql,/revision>\?/);assert.match(d.calls[1].sql,/capabilities_json=\?/);assert.ok(d.calls[1].sql.includes("status!='disabled'"));});
test("classifies exact replay, digest conflict and stale revision",async()=>{assert.equal((await persistAgentCapabilityRevision(db({changes:0,latest:{revision:2,digest:input.digest,capabilities_json:JSON.stringify(input.capabilities)}}),input)).status,"replayed");assert.equal((await persistAgentCapabilityRevision(db({changes:0,latest:{revision:2,digest:"b".repeat(64),capabilities_json:JSON.stringify(input.capabilities)}}),input)).status,"revision_conflict");assert.equal((await persistAgentCapabilityRevision(db({changes:0,latest:{revision:3,digest:"b".repeat(64),capabilities_json:JSON.stringify(input.capabilities)}}),input)).status,"stale_revision");});
test("rejects malformed tenant, digest, clock and expired snapshots before SQL",async()=>{for(const patch of [{tenantId:"../x"},{digest:"A".repeat(64)},{now:true},{expiresAt:20},{revision:0}])await assert.rejects(()=>persistAgentCapabilityRevision(db(),{...input,...patch}));});
test("reads a tenant-scoped immutable revision",async()=>{const d=db({latest:{revision:2,digest:input.digest,capabilities_json:'{"messages":true}',observed_at:10,expires_at:100,created_at:20}});const row=await getAgentCapabilityRevision(d,"tenant-1","agent-1",2);assert.deepEqual(row,{revision:2,digest:input.digest,capabilities:{messages:true},observedAt:10,expiresAt:100,createdAt:20});});
