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
 assert.match(db.calls[0].sql,/WHERE tenant_id=\? AND id>\? AND context_id=\?/);
 assert.equal(db.calls[0].args[0],"tenant-1");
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


test("task list applies bounded updated-time filters and binds them to cursor and page queries", async () => {
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {
  async first(){calls.push({kind:"first",sql,args});return {...row,id:"task-0",updated_at:150};},
  async all(){calls.push({kind:"all",sql,args});return {results:[row]};},
 };}};}};
 const result=await listTasks(db,"tenant-1",{contextId:"ctx-1",status:"working",updatedSince:100,updatedUntil:200,after:"task-0",limit:5});
 assert.equal(result.items.length,1);
 assert.equal(calls.length,2);
 for(const call of calls){
  assert.match(call.sql,/tenant_id=\?/);
  assert.match(call.sql,/context_id=\?/);
  assert.match(call.sql,/status=\?/);
  assert.match(call.sql,/updated_at>=\?/);
  assert.match(call.sql,/updated_at<\?/);
  assert.deepEqual(call.args.slice(0,6),["tenant-1","task-0","ctx-1","working",100,200]);
 }
});

test("task list rejects foreign or filter-mismatched cursors before page query", async () => {
 let pageCalls=0;
 const db={prepare(sql){return {bind(){return {
  async first(){return null;},
  async all(){pageCalls++;return {results:[]};},
 };}};}};
 await assert.rejects(()=>listTasks(db,"tenant-1",{after:"foreign",status:"completed"}),/cursor is invalid/);
 assert.equal(pageCalls,0);
});

test("task list validates updated-time window and maximum duration", async () => {
 const db=dbMock();
 await assert.rejects(()=>listTasks(db,"tenant-1",{updatedSince:200,updatedUntil:100}),/positive/);
 await assert.rejects(()=>listTasks(db,"tenant-1",{updatedSince:0,updatedUntil:366*86400+1}),/366 days/);
});

test("HTTP task list rejects duplicate, empty, unknown and malformed parameters before DB", async () => {
 for (const query of [
  "limit=1&limit=2","after=","unknown=1","updatedSince=nope",
  "updatedUntil=1.5","status=unknown","updatedSince=100&updatedUntil=100",
 ]) {
  const db=dbMock();
  const response=await handleA2ATaskRequest(new Request("https://hub/v1/a2a/tasks?"+query),db,{tenantId:"tenant-1",scopes:["tasks:read"]});
  assert.equal(response.status,400,query);
  assert.equal(db.calls.length,0,query);
 }
});

test("HTTP task list supports positive bounded updated-time query", async () => {
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {
  async all(){calls.push({sql,args});return {results:[row]};},
  async first(){calls.push({sql,args});return row;},
 };}};}};
 const response=await handleA2ATaskRequest(new Request("https://hub/v1/a2a/tasks?updatedSince=100&updatedUntil=200&limit=10"),db,{tenantId:"tenant-1",scopes:["tasks:read"]});
 assert.equal(response.status,200);
 assert.equal(calls.length,1);
 assert.match(calls[0].sql,/updated_at>=\?/);
 assert.match(calls[0].sql,/updated_at<\?/);
});


test("task list fences target Agent filter into cursor and page queries", async () => {
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {
  async first(){calls.push({kind:"first",sql,args});return row;},
  async all(){calls.push({kind:"all",sql,args});return {results:[row]};},
 };}};}};
 const result=await listTasks(db,"tenant-1",{targetAgentId:"agent-2",after:"task-0",limit:5});
 assert.equal(result.items.length,1);assert.equal(calls.length,2);
 for(const call of calls){assert.match(call.sql,/target_agent_id=\?/);assert.ok(call.args.includes("agent-2"));}
});

test("task list HTTP accepts targetAgentId and rejects empty or duplicate values before DB", async () => {
 const db=dbMock();
 const response=await handleA2ATaskRequest(new Request("https://hub/v1/a2a/tasks?targetAgentId=agent-2"),db,{tenantId:"tenant-1",scopes:["tasks:read"]});
 assert.equal(response.status,200);
 const query=db.calls.find(x=>x.sql?.includes("FROM a2a_tasks"));
 assert.ok(query);assert.match(query.sql,/target_agent_id=\?/);assert.ok(query.args.includes("agent-2"));
 for(const queryString of ["targetAgentId=","targetAgentId=a&targetAgentId=b"]){
  const invalidDb=dbMock();
  const invalid=await handleA2ATaskRequest(new Request("https://hub/v1/a2a/tasks?"+queryString),invalidDb,{tenantId:"tenant-1",scopes:["tasks:read"]});
  assert.equal(invalid.status,400);assert.equal(invalidDb.calls.length,0);
 }
});


test("task detail returns a stable ETag and supports conditional polling with 304", async () => {
 const firstDb=dbMock();
 const first=await handleA2ATaskRequest(
  new Request("https://hub/v1/a2a/tasks/task-1"),
  firstDb,
  {tenantId:"tenant-1",scopes:["tasks:read"]},
 );
 assert.equal(first.status,200);
 const etag=first.headers.get("etag");
 assert.equal(etag,'"task-task-1:submitted:10:"');
 assert.equal((await first.json()).task.id,"task-1");
 assert.equal(firstDb.calls.length,1);

 const secondDb=dbMock();
 const second=await handleA2ATaskRequest(
  new Request("https://hub/v1/a2a/tasks/task-1",{headers:{"if-none-match":etag}}),
  secondDb,
  {tenantId:"tenant-1",scopes:["tasks:read"]},
 );
 assert.equal(second.status,304);
 assert.equal(second.headers.get("etag"),etag);
 assert.equal(await second.text(),"");
 assert.equal(secondDb.calls.length,1);
});

test("task detail conditional polling supports weak and list validators without bypassing tenant scope", async () => {
 const weakDb=dbMock();
 const weak=await handleA2ATaskRequest(
  new Request("https://hub/v1/a2a/tasks/task-1",{headers:{"if-none-match":'W/"task-task-1:submitted:10:", "other"'}}),
  weakDb,
  {tenantId:"tenant-1",scopes:["tasks:read"]},
 );
 assert.equal(weak.status,304);
 const deniedDb=dbMock();
 const denied=await handleA2ATaskRequest(
  new Request("https://hub/v1/a2a/tasks/task-1",{headers:{"if-none-match":"*"}}),
  deniedDb,
  {tenantId:"tenant-1",scopes:[]},
 );
 assert.equal(denied.status,403);
 assert.equal(deniedDb.calls.length,0);
});


test("task completion-time filters are tenant-scoped and fenced into cursor and page SQL", async () => {
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {
  async first(){calls.push({kind:"first",sql,args});return {...row,id:"task-cursor",completed_at:150};},
  async all(){calls.push({kind:"all",sql,args});return {results:[{...row,completed_at:160}]};},
 };}};}};
 const result=await listTasks(db,"tenant-1",{completedSince:100,completedUntil:200,after:"task-cursor",limit:5});
 assert.equal(result.items.length,1);assert.equal(calls.length,2);
 for(const call of calls){assert.match(call.sql,/tenant_id=\?/);assert.match(call.sql,/completed_at>=\?/);assert.match(call.sql,/completed_at<\?/);}
 assert.deepEqual(calls[0].args,["tenant-1","task-cursor",100,200]);
 assert.deepEqual(calls[1].args,["tenant-1","task-cursor",100,200,6]);
});

test("task completion-time filters reject invalid windows and malformed HTTP parameters before DB", async () => {
 await assert.rejects(()=>listTasks(dbMock(),"tenant-1",{completedSince:200,completedUntil:100}),/positive/);
 await assert.rejects(()=>listTasks(dbMock(),"tenant-1",{completedSince:0,completedUntil:366*86400+1}),/366 days/);
 for(const query of ["completedSince=nope","completedUntil=-1","completedSince=1&completedSince=2","completedSince=200&completedUntil=100"]){
  const db=dbMock();const response=await handleA2ATaskRequest(new Request("https://hub/v1/a2a/tasks?"+query),db,{tenantId:"tenant-1",scopes:["tasks:read"]});
  assert.equal(response.status,400,query);assert.equal(db.calls.length,0,query);
 }
});


test("task initiator filter is tenant-scoped and fenced into cursor and page SQL", async () => {
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {
  async first(){calls.push({kind:"first",sql,args});return {...row,id:"task-cursor",initiator_agent_id:"agent-a"};},
  async all(){calls.push({kind:"all",sql,args});return {results:[{...row,id:"task-next",initiator_agent_id:"agent-a"}]};},
 };}};}};
 const out=await listTasks(db,"tenant-1",{after:"task-cursor",initiatorAgentId:"agent-a",limit:5});
 assert.equal(out.items.length,1);assert.equal(calls.length,2);
 for(const call of calls){assert.match(call.sql,/tenant_id=\?/);assert.match(call.sql,/initiator_agent_id=\?/);}
 assert.deepEqual(calls[0].args,["tenant-1","task-cursor","agent-a"]);
 assert.deepEqual(calls[1].args,["tenant-1","task-cursor","agent-a",6]);
});

test("task initiator filter is exposed by HTTP and rejects empty or duplicate values before DB", async () => {
 const identity={tenantId:"tenant-1",scopes:["tasks:read"]};
 const db=dbMock();
 const ok=await handleA2ATaskRequest(new Request("https://hub/v1/a2a/tasks?initiatorAgentId=agent-a"),db,identity);
 assert.equal(ok.status,200);
 assert.ok(db.calls[0].sql.includes("initiator_agent_id=?"));
 for(const query of ["initiatorAgentId=","initiatorAgentId=a&initiatorAgentId=b","unknown=1"]){
  const invalid=dbMock();const response=await handleA2ATaskRequest(new Request("https://hub/v1/a2a/tasks?"+query),invalid,identity);
  assert.equal(response.status,400,query);assert.equal(invalid.calls.length,0,query);
 }
});


test("task creation-time filters are tenant-scoped and fenced into cursor and page SQL", async () => {
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {
  async first(){calls.push({kind:"first",sql,args});return {...row,id:"task-cursor",created_at:150};},
  async all(){calls.push({kind:"all",sql,args});return {results:[{...row,id:"task-next",created_at:160}]};},
 };}};}};
 const out=await listTasks(db,"tenant-1",{after:"task-cursor",createdSince:100,createdUntil:200,limit:5});
 assert.equal(out.items.length,1);assert.equal(calls.length,2);
 for(const call of calls){assert.ok(call.sql.includes("tenant_id=?"));assert.ok(call.sql.includes("created_at>=?"));assert.ok(call.sql.includes("created_at<?"));}
 assert.deepEqual(calls[0].args,["tenant-1","task-cursor",100,200]);
 assert.deepEqual(calls[1].args,["tenant-1","task-cursor",100,200,6]);
});

test("task creation-time HTTP filters accept valid bounds and reject malformed input before DB", async () => {
 const identity={tenantId:"tenant-1",scopes:["tasks:read"]};
 const db=dbMock();
 const ok=await handleA2ATaskRequest(new Request("https://hub/v1/a2a/tasks?createdSince=100&createdUntil=200"),db,identity);
 assert.equal(ok.status,200);
 const query=db.calls.find(call=>call.sql?.includes("FROM a2a_tasks"));
 assert.ok(query);assert.ok(query.sql.includes("created_at>=?"));assert.ok(query.sql.includes("created_at<?"));
 for(const queryString of ["createdSince=nope","createdUntil=-1","createdSince=200&createdUntil=100","createdSince=1&createdSince=2","createdSince="]){
  const invalid=dbMock();
  const response=await handleA2ATaskRequest(new Request("https://hub/v1/a2a/tasks?"+queryString),invalid,identity);
  assert.equal(response.status,400,queryString);assert.equal(invalid.calls.length,0,queryString);
 }
});
