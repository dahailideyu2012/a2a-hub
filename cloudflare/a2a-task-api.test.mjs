import test from "node:test";
import assert from "node:assert/strict";
import { submitTask, getTask, listTasks, cancelTask, handleA2ATaskRequest } from "./a2a-task-api.js";

const identity = { tenantId: "tenant-1", scopes: ["tasks:write", "tasks:read", "tasks:cancel"] };
const row = { id: "task-1", tenant_id: "tenant-1", context_id: "ctx-1", initiator_agent_id: "agent-1",
  target_agent_id: "agent-2", idempotency_key: "req-1", status: "submitted", task_json: '{"message":"hello"}',
  result_json: null, error_json: null, created_at: 10, updated_at: 10, completed_at: null };
function dbMock({ agent = { id: "agent-1" }, task = row, rows = [row], changes = 1 } = {}) {
 const calls = [];
 return { calls, prepare(sql) { return { bind(...args) { return {
  async first() { calls.push({sql,args}); if(sql.startsWith("SELECT id FROM agents")) return agent; if(sql.includes("FROM a2a_tasks")) return task; return null; },
  async all() { calls.push({sql,args}); return {results:rows}; },
  async run() { calls.push({sql,args}); return {meta:{changes}}; },
 };}};}};
}
test("submission verifies active tenant-owned Agents and persists a bounded task", async () => {
 const db=dbMock();
 const out=await submitTask(db,identity,{contextId:"ctx-1",initiatorAgentId:"agent-1",targetAgentId:"agent-2",idempotencyKey:"req-1",task:{message:"hello"}},10);
 assert.equal(out.task.id,"task-1");
 assert.match(db.calls.find(x=>x.sql?.startsWith("INSERT")).sql,/ON CONFLICT\(tenant_id,idempotency_key\)/);
});
test("submission rejects inactive initiator before insert", async () => {
 const db=dbMock({agent:null});
 await assert.rejects(()=>submitTask(db,identity,{contextId:"c",initiatorAgentId:"agent-1",idempotencyKey:"k",task:{}}),/not active/);
 assert.equal(db.calls.some(x=>x.sql?.startsWith("INSERT")),false);
});
test("task listing always filters tenant and validates cursor bounds", async () => {
 const db=dbMock();
 const out=await listTasks(db,"tenant-1",{contextId:"ctx-1",limit:10});
 assert.equal(out.items.length,1);
 assert.match(db.calls[0].sql,/WHERE tenant_id=\? AND id>\? AND context_id=\?/);
 assert.equal(db.calls[0].args[0],"tenant-1");
 await assert.rejects(()=>listTasks(db,"tenant-1",{limit:101}),/between 1 and 100/);
});
test("cancel is tenant-scoped and only changes non-terminal tasks", async () => {
 const db=dbMock();
 assert.equal(await cancelTask(db,"tenant-1","task-1",20),true);
 assert.match(db.calls[0].sql,/status NOT IN \('completed','failed','canceled'\)/);
 assert.equal(db.calls[0].args[2],"tenant-1");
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

test("getTask does not expose another tenant's task even with a colliding id", async () => {
 const otherTenant = { ...row, tenant_id: "tenant-2" };
 const calls = [];
 const db = {
   prepare(sql) {
     return { bind(...args) {
       return { async first() {
         calls.push({sql,args});
         if (sql.includes("FROM a2a_tasks")) {
           if (sql.includes("tenant_id=?") && args[0] !== otherTenant.tenant_id) return null;
           return otherTenant;
         }
         return null;
       }};
     }};
   },
 };
 assert.equal(await getTask(db,"tenant-1","task-1"),null);
 assert.match(calls[0].sql,/WHERE tenant_id=\\? AND id=\\?/);
});
