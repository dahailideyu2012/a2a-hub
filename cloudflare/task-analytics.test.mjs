import test from "node:test";
import assert from "node:assert/strict";
import {getTaskStatusSummary,getTaskCreatedDaily,getTaskCompletionLatency,getTaskOpenAgeSummary,getTaskFailureDaily,getTaskCompletionSla,getTaskOutboxStatusSummary,getTaskOutboxDaily,getTaskExecutionLeaseSummary,getTaskOutboxAgeSummary,getTaskOutboxNextAttemptDaily,getTaskExecutionLeaseExpiryDaily} from "./task-analytics.js";
function mock(rows=[]){const calls=[];return {calls,prepare(sql){return {bind(...args){return {sql,args,async all(){calls.push({sql,args});return {results:rows};},async first(){calls.push({sql,args});return rows[0]||null;}};}};}};}
test("task status summary is tenant-fenced and time-bounded",async()=>{const db=mock([{status:"completed",task_count:2,first_created_at:110,last_created_at:190}]);const r=await getTaskStatusSummary(db,"tenant-1",{since:100,until:200});assert.equal(r.groups[0].taskCount,2);assert.deepEqual(db.calls[0].args,["tenant-1",100,200]);assert.match(db.calls[0].sql,/FROM a2a_tasks WHERE tenant_id=\?/);});
test("task created daily groups by UTC day and status",async()=>{const db=mock();await getTaskCreatedDaily(db,"tenant-1",{since:100,until:200});assert.match(db.calls[0].sql,/strftime\('%Y-%m-%d'/);assert.match(db.calls[0].sql,/GROUP BY day,status/);});
test("task completion latency excludes negative and unfinished tasks",async()=>{const db=mock([{completed_count:0,average_seconds:null,minimum_seconds:null,maximum_seconds:null}]);const r=await getTaskCompletionLatency(db,"tenant-1",{since:100,until:200});assert.equal(r.averageSeconds,null);assert.match(db.calls[0].sql,/status='completed'/);assert.match(db.calls[0].sql,/completed_at>=created_at/);});
test("task analytics reject invalid range before query",async()=>{const db=mock();await assert.rejects(()=>getTaskStatusSummary(db,"tenant-1",{since:1,until:1}),/range/);assert.equal(db.calls.length,0);});

test("open task age summary is tenant-fenced and validates as-of window before DB",async()=>{const db=mock([{status:"working",age_bucket:"0-1h",task_count:2,first_created_at:190,last_created_at:199}]);const r=await getTaskOpenAgeSummary(db,"tenant-1",{asOf:200,maxAgeSeconds:100});assert.equal(r.groups[0].ageBucket,"0-1h");assert.deepEqual(db.calls[0].args,[200-3600,200-86400,200-7*86400,"tenant-1",100,200]);assert.match(db.calls[0].sql,/status IN \('submitted','working'\)/);const bad=mock();await assert.rejects(()=>getTaskOpenAgeSummary(bad,"tenant-1",{asOf:10,maxAgeSeconds:20}),/range/);assert.equal(bad.calls.length,0);});
test("failed task daily summary groups tenant failures by UTC creation day",async()=>{const db=mock([{day:"1970-01-01",task_count:1,first_created_at:100,last_created_at:100}]);const r=await getTaskFailureDaily(db,"tenant-1",{since:100,until:200});assert.equal(r.days[0].taskCount,1);assert.match(db.calls[0].sql,/status='failed'/);assert.match(db.calls[0].sql,/strftime\('%Y-%m-%d'/);assert.deepEqual(db.calls[0].args,["tenant-1",100,200]);});
test("completion SLA buckets exclude unfinished and negative-duration tasks",async()=>{const db=mock([{latency_bucket:"1-5m",task_count:2,average_seconds:100,minimum_seconds:80,maximum_seconds:120}]);const r=await getTaskCompletionSla(db,"tenant-1",{since:100,until:200});assert.equal(r.buckets[0].latencyBucket,"1-5m");assert.match(db.calls[0].sql,/status='completed'/);assert.match(db.calls[0].sql,/completed_at>=created_at/);assert.deepEqual(db.calls[0].args,["tenant-1",100,200]);});

test("outbox status summary is tenant-fenced and excludes payload material",async()=>{const db=mock([{status:"pending",outbox_count:2,total_attempts:5,max_attempts:4,earliest_next_attempt_at:120,latest_next_attempt_at:180}]);const r=await getTaskOutboxStatusSummary(db,"tenant-1");assert.equal(r.groups[0].totalAttempts,5);assert.deepEqual(db.calls[0].args,["tenant-1"]);assert.match(db.calls[0].sql,/FROM task_outbox WHERE tenant_id=\?/);assert.doesNotMatch(db.calls[0].sql,/payload_json/);});
test("outbox daily analytics validates range before query and groups by UTC day and status",async()=>{const db=mock([{day:"1970-01-01",status:"pending",outbox_count:2,total_attempts:3,max_attempts:2}]);const r=await getTaskOutboxDaily(db,"tenant-1",{since:100,until:200});assert.equal(r.days[0].outboxCount,2);assert.match(db.calls[0].sql,/strftime\('%Y-%m-%d'/);assert.match(db.calls[0].sql,/GROUP BY day,status/);assert.deepEqual(db.calls[0].args,["tenant-1",100,200]);const bad=mock();await assert.rejects(()=>getTaskOutboxDaily(bad,"tenant-1",{since:200,until:100}),/range/);assert.equal(bad.calls.length,0);});
test("execution lease summary separates expired and active working leases by authenticated tenant",async()=>{const db=mock([{lease_state:"expired",task_count:1,total_attempts:3,earliest_lease_until:90,latest_lease_until:90}]);const r=await getTaskExecutionLeaseSummary(db,"tenant-1",{asOf:100});assert.equal(r.groups[0].leaseState,"expired");assert.deepEqual(db.calls[0].args,[100,"tenant-1"]);assert.match(db.calls[0].sql,/tenant_id=\? AND status='working'/);assert.match(db.calls[0].sql,/execution_lease_until IS NOT NULL/);const bad=mock();await assert.rejects(()=>getTaskExecutionLeaseSummary(bad,"tenant-1",{asOf:-1}),/asOf/);assert.equal(bad.calls.length,0);});


test("task outbox age summary uses bounded deterministic age buckets and tenant fence",async()=>{
 const db=mock([{status:"pending",age_bucket:"1-24h",outbox_count:2,total_attempts:4,max_attempts:3,first_created_at:100,last_created_at:150}]);
 const r=await getTaskOutboxAgeSummary(db,"tenant-1",{asOf:200,maxAgeSeconds:100});
 assert.equal(r.groups[0].ageBucket,"1-24h");assert.deepEqual(db.calls[0].args,[200-3600,200-86400,200-7*86400,"tenant-1",100,200]);
 assert.match(db.calls[0].sql,/FROM task_outbox WHERE tenant_id=\?/);assert.doesNotMatch(db.calls[0].sql,/payload_json/);
 const bad=mock();await assert.rejects(()=>getTaskOutboxAgeSummary(bad,"tenant-1",{asOf:10,maxAgeSeconds:0}),/range/);assert.equal(bad.calls.length,0);
});

test("task outbox next-attempt daily groups scheduled retries by UTC day and status",async()=>{
 const db=mock([{day:"2026-12-20",status:"pending",outbox_count:3,earliest_next_attempt_at:100,latest_next_attempt_at:190}]);
 const r=await getTaskOutboxNextAttemptDaily(db,"tenant-1",{since:100,until:200});
 assert.equal(r.days[0].outboxCount,3);assert.deepEqual(db.calls[0].args,["tenant-1",100,200]);
 assert.match(db.calls[0].sql,/next_attempt_at IS NOT NULL AND next_attempt_at>=\? AND next_attempt_at</);
 assert.match(db.calls[0].sql,/strftime\('%Y-%m-%d'/);
});

test("task execution lease expiry daily separates expired and active leases in a bounded tenant window",async()=>{
 const db=mock([{day:"2026-12-20",lease_state:"expired",task_count:1,total_attempts:2}]);
 const r=await getTaskExecutionLeaseExpiryDaily(db,"tenant-1",{since:100,until:200,asOf:150});
 assert.deepEqual(r.days,[{day:"2026-12-20",leaseState:"expired",taskCount:1,totalAttempts:2}]);
 assert.deepEqual(db.calls[0].args,[150,"tenant-1",100,200]);assert.match(db.calls[0].sql,/status='working'/);
 const bad=mock();await assert.rejects(()=>getTaskExecutionLeaseExpiryDaily(bad,"tenant-1",{since:100,until:200,asOf:-1}),/asOf/);assert.equal(bad.calls.length,0);
});
