import test from "node:test";
import assert from "node:assert/strict";
import { dispatchTaskOutbox, handleTaskQueue, MAX_ATTEMPTS } from "./task-queue.js";

function dbMock(rows) {
 const calls=[];
 return {calls,prepare(sql){return {bind(...args){return {
  async all(){calls.push({sql,args});return {results:rows};},
  async run(){calls.push({sql,args});return {meta:{changes:1}};},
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
 assert.match(db.calls[0].sql,/RETURNING id,tenant_id,task_id/);
 assert.match(db.calls[1].sql,/status='dispatched'/);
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
