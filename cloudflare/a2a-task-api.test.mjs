import test from "node:test";
import assert from "node:assert/strict";
import { submitTask, getTask, listTasks, cancelTask, handleA2ATaskRequest } from "./a2a-task-api.js";

const identity = { tenantId: "tenant-1", keyId: "key-1", scopes: ["tasks:write", "tasks:read", "tasks:cancel"] };
const row = { id: "task-1", tenant_id: "tenant-1", context_id: "ctx-1", initiator_agent_id: "agent-1",
  target_agent_id: "agent-2", idempotency_key: "req-1", status: "submitted", task_json: '{"message":"hello"}',
  result_json: null, error_json: null, created_at: 10, updated_at: 10, completed_at: null };
function dbMock({ agent = { id: "agent-1" }, task = row, rows = [row], changes = 1 } = {}) {
 const calls = [];
 return {
  calls,
  prepare(sql) {
   return {
    sql, args: [],
    bind(...args) { this.args = args; return this; },
    async first() { calls.push({sql,args:this.args}); if(sql.startsWith("SELECT id FROM agents")) return agent; if(sql.includes("FROM tenants t LEFT JOIN plan_catalog")) return {plan_code:"free",included_units:1000}; if(sql.includes("FROM usage_events WHERE tenant_id=? AND request_id=?")) return null; if(sql.includes("FROM a2a_tasks")) return task; return null; },
    async all() { calls.push({sql,args:this.args}); return {results:rows}; },
    async run() { calls.push({sql,args:this.args}); return {meta:{changes}}; },
   };
  },
  async batch(statements) {
   calls.push({batch:statements.length});
   for (const statement of statements) calls.push({sql:statement.sql,args:statement.args,inBatch:true});
   return statements.map(() => ({meta:{changes}}));
  },
 };
}
test("submission verifies active tenant-owned Agents and atomically creates task plus outbox", async () => {
 const db=dbMock();
 const out=await submitTask(db,identity,{contextId:"ctx-1",initiatorAgentId:"agent-1",targetAgentId:"agent-2",idempotencyKey:"req-1",task:{message:"hello"}},10);
 assert.equal(out.task.id,"task-1");
 assert.equal(db.calls.find(x=>x.batch)?.batch,3);
 assert.match(db.calls.find(x=>x.inBatch && x.sql?.startsWith("INSERT OR IGNORE INTO a2a_tasks")).sql,/WHERE EXISTS [(]SELECT 1 FROM usage_events/);
 assert.match(db.calls.find(x=>x.inBatch && x.sql?.startsWith("INSERT OR IGNORE INTO a2a_tasks")).sql,/WHERE EXISTS [(]SELECT 1 FROM usage_events/);
 assert.match(db.calls.find(x=>x.sql?.startsWith("INSERT INTO task_outbox")).sql,/SELECT .* FROM a2a_tasks/);
});
test("submission rejects inactive initiator before any insert", async () => {
 const db=dbMock({agent:null});
 await assert.rejects(()=>submitTask(db,identity,{contextId:"c",initiatorAgentId:"agent-1",idempotencyKey:"k",task:{}}),/not active/);
 assert.equal(db.calls.some(x=>x.batch),false);
});
test("task listing always filters tenant and validates cursor bounds", async () => {
 const db=dbMock();
 const out=await listTasks(db,"tenant-1",{contextId:"ctx-1",limit:10});
 assert.equal(out.items.length,1);
 assert.match(db.calls[0].sql,/WHERE tenant_id=\? AND \(\?='' OR context_id=\?\)/);
 assert.match(db.calls[0].sql,/ORDER BY created_at DESC,id DESC/);
 assert.deepEqual(db.calls[0].args,["tenant-1","ctx-1","ctx-1","","","","","",11]);
 await assert.rejects(()=>listTasks(db,"tenant-1",{limit:101}),/between 1 and 100/);
});
test("cancel is tenant-scoped and atomically cancels only tasks with pending outbox", async () => {
 const db=dbMock();
 assert.equal(await cancelTask(db,"tenant-1","task-1",20),true);
 const update=db.calls.find(x=>x.sql?.startsWith("UPDATE a2a_tasks"));
 assert.match(update.sql,/status NOT IN \('completed','failed','canceled'\)/);
 assert.match(update.sql,/task_outbox WHERE tenant_id=\? AND task_id=\? AND status='pending'/);
 assert.equal(update.args[2],"tenant-1");
 assert.match(db.calls.find(x=>x.sql?.startsWith("UPDATE task_outbox")).sql,/status='pending'/);
});
test("cancel cannot claim success once task outbox is no longer pending", async () => {
 const db=dbMock({changes:0});
 assert.equal(await cancelTask(db,"tenant-1","task-1",20),false);
 const update=db.calls.find(x=>x.sql?.startsWith("UPDATE a2a_tasks"));
 assert.match(update.sql,/EXISTS \(SELECT 1 FROM task_outbox/);
});
test("HTTP handlers enforce scopes before database calls", async () => {
 const db=dbMock();
 const response=await handleA2ATaskRequest(new Request("https://hub/v1/a2a/tasks"),db,{tenantId:"tenant-1",scopes:[]});
 assert.equal(response.status,403);
 assert.equal(db.calls.length,0);
});
test("same task idempotency key with changed content is rejected", async () => {
 const db=dbMock({task:{...row,task_json:'{"message":"original"}'}});
 await assert.rejects(
   ()=>submitTask(db,identity,{contextId:"ctx-1",initiatorAgentId:"agent-1",targetAgentId:"agent-2",idempotencyKey:"req-1",task:{message:"changed"}},20),
   (error)=>error.code==="idempotency_conflict"
 );
});
test("getTask binds tenant id in its SQL predicate", async () => {
 const db=dbMock();
 assert.equal((await getTask(db,"tenant-1","task-1")).id,"task-1");
 const query=db.calls.find(x=>x.sql?.includes("FROM a2a_tasks WHERE tenant_id=? AND id=?"));
 assert.ok(query);
 assert.deepEqual(query.args,["tenant-1","task-1"]);
});
test("task lookup cannot disclose another tenant's colliding task id", async () => {
 const foreign={...row,tenant_id:"tenant-2"};
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {async first(){
  calls.push({sql,args});
  if(!sql.includes("FROM a2a_tasks")) return null;
  if(sql.includes("tenant_id=?") && args[0]!==foreign.tenant_id) return null;
  return foreign;
 }};}};}};
 assert.equal(await getTask(db,"tenant-1","task-1"),null);
 assert.match(calls[0].sql,/WHERE tenant_id=\? AND id=\?/);
});

test("task submission is denied when the atomic usage reservation cannot be inserted", async () => {
 const db=dbMock({task:null});
 await assert.rejects(
   ()=>submitTask(db,identity,{contextId:"ctx-1",initiatorAgentId:"agent-1",targetAgentId:"agent-2",idempotencyKey:"over-limit",task:{message:"hello"}},10),
   error=>error.code==="quota_exceeded"
 );
 const batch=db.calls.filter(x=>x.inBatch);
 assert.equal(batch.length,3);
 assert.ok(batch[0].sql.startsWith("INSERT INTO usage_events"));
 assert.ok(batch[1].sql.startsWith("INSERT OR IGNORE INTO a2a_tasks"));
 assert.ok(batch[1].sql.includes("WHERE EXISTS (SELECT 1 FROM usage_events"));
 assert.ok(batch[2].sql.startsWith("INSERT INTO task_outbox"));
});

test("HTTP task submission returns 429 when the tenant monthly allowance is exhausted", async () => {
 const db=dbMock({task:null});
 const response=await handleA2ATaskRequest(new Request("https://hub/v1/a2a/tasks",{
  method:"POST",headers:{"content-type":"application/json"},
  body:JSON.stringify({contextId:"ctx-1",initiatorAgentId:"agent-1",targetAgentId:"agent-2",idempotencyKey:"over-limit-http",task:{message:"hello"}}),
 }),db,identity);
 assert.equal(response.status,429);
 assert.equal((await response.json()).error,"monthly_usage_quota_exceeded");
});


test("task cursor is bound to tenant, context and status with stable chronological seek", async () => {
 const next={...row,id:"task-2",created_at:9};
 const db=dbMock({task:row,rows:[next]});
 const out=await listTasks(db,"tenant-1",{contextId:"ctx-1",status:"submitted",limit:1,after:"task-1"});
 assert.equal(out.items[0].id,"task-2");
 assert.equal(db.calls.length,2);
 assert.ok(db.calls[0].sql.includes("WHERE tenant_id=? AND id=?"));
 assert.ok(db.calls[0].sql.includes("context_id=?"));
 assert.ok(db.calls[0].sql.includes("status=?"));
 assert.deepEqual(db.calls[0].args,["tenant-1","task-1","ctx-1","ctx-1","submitted","submitted","",""]);
 assert.ok(db.calls[1].sql.includes("created_at<? OR (created_at=? AND id<?)"));
 assert.ok(db.calls[1].sql.includes("ORDER BY created_at DESC,id DESC"));
 assert.deepEqual(db.calls[1].args,["tenant-1","ctx-1","ctx-1","submitted","submitted","","",10,10,"task-1",2]);
});

test("task cursor outside the tenant or active filters is rejected before page query", async () => {
 const db=dbMock({task:null});
 await assert.rejects(()=>listTasks(db,"tenant-1",{after:"task-foreign",contextId:"ctx-1",status:"submitted"}),/cursor is invalid/);
 assert.equal(db.calls.length,1);
 assert.deepEqual(db.calls[0].args,["tenant-1","task-foreign","ctx-1","ctx-1","submitted","submitted","",""]);
});

test("task list HTTP route rejects duplicate, empty and unknown query parameters before DB", async () => {
 const db=dbMock();
 for(const query of ["?limit=1&limit=2","?after=","?contextId=","?status=submitted&status=failed","?unknown=1"]){
  const response=await handleA2ATaskRequest(new Request("https://hub/v1/a2a/tasks"+query),db,identity);
  assert.equal(response.status,400,query);
 }
 assert.equal(db.calls.length,0);
});


test("task listing filters by initiator Agent and binds it to cursor and page SQL", async () => {
 const db=dbMock({task:row,rows:[row]});
 const out=await listTasks(db,"tenant-1",{initiatorAgentId:"agent-1",contextId:"ctx-1",status:"submitted",after:"task-1",limit:5});
 assert.equal(out.items[0].initiatorAgentId,"agent-1");
 assert.ok(db.calls[0].sql.includes("initiator_agent_id=?"));
 assert.deepEqual(db.calls[0].args,["tenant-1","task-1","ctx-1","ctx-1","submitted","submitted","agent-1","agent-1"]);
 assert.ok(db.calls[1].sql.includes("initiator_agent_id=?"));
 assert.ok(db.calls[1].sql.includes("created_at<? OR (created_at=? AND id<?)"));
 assert.deepEqual(db.calls[1].args,["tenant-1","ctx-1","ctx-1","submitted","submitted","agent-1","agent-1",10,10,"task-1",6]);
});

test("task initiator Agent filter rejects malformed values before database access", async () => {
 const db=dbMock();
 await assert.rejects(()=>listTasks(db,"tenant-1",{initiatorAgentId:"bad id"}),/initiatorAgentId is invalid/);
 assert.equal(db.calls.length,0);
});

test("task list HTTP rejects empty, duplicate and malformed initiatorAgentId before DB", async () => {
 const db=dbMock();
 for (const query of ["?initiatorAgentId=", "?initiatorAgentId=agent-1&initiatorAgentId=agent-2", "?initiatorAgentId=bad%20id", "?unknown=1"]) {
  const response=await handleA2ATaskRequest(new Request("https://hub/v1/a2a/tasks"+query),db,identity);
  assert.equal(response.status,400,query);
 }
 assert.equal(db.calls.length,0);
 const ok=await handleA2ATaskRequest(new Request("https://hub/v1/a2a/tasks?initiatorAgentId=agent-1"),db,identity);
 assert.equal(ok.status,200);
 assert.deepEqual(db.calls[0].args,["tenant-1","","","","","agent-1","agent-1",51]);
});
