import test from "node:test";
import assert from "node:assert/strict";
import { dispatchTaskOutbox, recoverStaleTaskExecutions, handleTaskQueue, MAX_ATTEMPTS } from "./task-queue.js";

function dbMock(rows, runChanges = 1) {
 const calls=[];
 return {calls,prepare(sql){return {bind(...args){return {
  async all(){calls.push({sql,args});return {results:rows.map(row=>sql.includes("RETURNING") ? {...row,lease_token:row.lease_token || "lease-token"} : row)};},
  async run(){calls.push({sql,args});return {meta:{changes:runChanges}};},
 };}};}};
}
test("task dispatcher leases due outbox rows and sends tenant-bound payloads", async () => {
 const db=dbMock([{id:"o1",tenant_id:"t1",task_id:"task1",payload_json:'{"task":"x"}',attempts:1}]);
 const sent=[];
 const result=await dispatchTaskOutbox(db,{async send(value){sent.push(value);}},{now:100,limit:10});
 assert.equal(result.scanned,1);
 assert.equal(result.results[0].status,"dispatched");
 assert.equal(sent[0].tenantId,"t1");
 assert.equal(sent[0].taskId,"task1");
 assert.match(db.calls[0].sql,/lease_token=lower\(hex\(randomblob\(16\)\)\)/);
 assert.match(db.calls[0].sql,/RETURNING id,tenant_id,task_id.*lease_token/);
 assert.match(db.calls[1].sql,/status='dispatching' AND lease_token=\?/);
 assert.equal(db.calls[1].args.at(-1),"lease-token");
});
test("task dispatcher applies exponential retry and dead-letters at the attempt ceiling", async () => {
 const retryDb=dbMock([{id:"o1",tenant_id:"t1",task_id:"task1",payload_json:"{}",attempts:2}]);
 const retry=await dispatchTaskOutbox(retryDb,{async send(){throw new Error("offline");}},{now:100});
 assert.equal(retry.results[0].status,"retry");
 assert.equal(retry.results[0].retryAt,104);
 const deadDb=dbMock([{id:"o2",tenant_id:"t1",task_id:"task2",payload_json:"{}",attempts:MAX_ATTEMPTS}]);
 const dead=await dispatchTaskOutbox(deadDb,{async send(){throw new Error("offline");}},{now:100});
 assert.equal(dead.results[0].status,"dead");
 assert.match(deadDb.calls[1].sql,/status=\?/);
});
test("task outbox rejects invalid timestamps and unsafe deadlines before database access", async () => {
 for (const now of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "100"]) {
  const db=dbMock([]);
  await assert.rejects(() => dispatchTaskOutbox(db,{async send(){}},{now}),/now is invalid/);
  assert.equal(db.calls.length,0);
  await assert.rejects(() => recoverStaleTaskExecutions(db,{now}),/now is invalid/);
  assert.equal(db.calls.length,0);
 }
 for (const now of [Number.MAX_SAFE_INTEGER-119,Number.MAX_SAFE_INTEGER-3599]) {
  const db=dbMock([]);
  await assert.rejects(() => dispatchTaskOutbox(db,{async send(){}},{now}),/timestamp is invalid/);
  assert.equal(db.calls.length,0);
 }
});

test("task outbox accepts the upper safe retry horizon and binds exact deadlines", async () => {
 const now=Number.MAX_SAFE_INTEGER-3600;
 const db=dbMock([{id:"o-boundary",tenant_id:"t1",task_id:"task-boundary",payload_json:"{}",attempts:2}]);
 const result=await dispatchTaskOutbox(db,{async send(){throw new Error("offline");}},{now});
 assert.equal(result.results[0].status,"retry");
 assert.equal(result.results[0].retryAt,now+4);
 assert.equal(db.calls[0].args[0],now+120);
 assert.equal(db.calls[1].args[1],now+4);
});

test("task queue consumer retries without a handler and acknowledges successful execution", async () => {
 const retryCalls=[];
 await handleTaskQueue({messages:[{retry(options){retryCalls.push(options);}}]}, {});
 assert.equal(retryCalls[0].delaySeconds,60);
 let acked=0;
 let captured;
 await handleTaskQueue({messages:[{body:{taskId:"task1"},attempts:1,ack(){acked++;},retry(){}}]}, {
  TASK_HANDLER:{async fetch(request){captured=request;return new Response("ok",{status:200});}},
 });
 assert.equal(acked,1);
 assert.equal(new URL(captured.url).pathname,"/v1/internal/tasks/execute");
 assert.equal(captured.headers.get("x-a2a-internal"),"task-queue");
});

test("task execution handler retries transient downstream failures", async () => {
 let retry;
 await handleTaskQueue({messages:[{body:{taskId:"task-2"},attempts:3,ack(){},retry(options){retry=options;}}]}, {
  TASK_HANDLER:{async fetch(){return new Response("busy",{status:503});}}
 });
 assert.equal(retry.delaySeconds,8);
});

test("task queue consumer cancels handler response body before ack", async () => {
  let canceled = 0;
  let acked = 0;
  const message = { body: { taskId: "task-cleanup" }, attempts: 1, ack() { acked++; }, retry() {} };
  await handleTaskQueue({ messages: [message] }, {
    TASK_HANDLER: {
      async fetch() {
        const body = new ReadableStream({ cancel() { canceled++; } });
        return new Response(body, { status: 202 });
      },
    },
  });
  assert.equal(acked, 1);
  assert.equal(canceled, 1);
});


test("stale task dispatcher cannot finalize a lease reclaimed by another worker", async () => {
 const db=dbMock([{id:"o1",tenant_id:"t1",task_id:"task1",payload_json:"{}",attempts:1,lease_token:"old-token"}],0);
 const result=await dispatchTaskOutbox(db,{async send(){}},{now:500});
 assert.equal(result.results[0].status,"lease_lost");
 assert.match(db.calls[1].sql,/AND lease_token=\?/);
 assert.equal(db.calls[1].args.at(-1),"old-token");
});

test("stale task dispatcher cannot reschedule a reclaimed lease after send failure", async () => {
 const db=dbMock([{id:"o2",tenant_id:"t1",task_id:"task2",payload_json:"{}",attempts:2,lease_token:"old-token"}],0);
 const result=await dispatchTaskOutbox(db,{async send(){throw new Error("offline");}},{now:500});
 assert.equal(result.results[0].status,"lease_lost");
 assert.match(db.calls[1].sql,/AND lease_token=\?/);
 assert.equal(db.calls[1].args.at(-1),"old-token");
});
