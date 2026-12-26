import test from "node:test";
import assert from "node:assert/strict";
import {claimTaskExecutionLease,renewTaskExecutionLease,completeTaskExecutionLease,recoverExpiredTaskExecutionLeases} from "./task-execution-lease-store.js";
function db(row=null,changes=1) {
 const calls=[];
 return {calls,prepare(sql){return {sql,bind(...args){return {sql,args,async first(){calls.push({sql,args});return row;}};}};},
  async batch(stmts){calls.push(...stmts.map(x=>x.sql));return stmts.map(()=>({meta:{changes}}));}
 };
}
const base={tenantId:"t1",taskId:"task1",workerId:"worker1",now:100};
test("claim uses one fenced atomic UPDATE with bounded lease ceiling",async()=>{const d=db({id:"task1",execution_attempts:1,execution_lease_generation:2,execution_lease_token:"a".repeat(32),execution_lease_until:160,execution_lease_max_until:1000});const r=await claimTaskExecutionLease(d,base);assert.equal(r.claimed,true);assert.match(d.calls[0].sql,/execution_lease_generation=execution_lease_generation\+1/);assert.match(d.calls[0].sql,/execution_attempts<execution_max_attempts/);});
test("renew and completion require exact tenant, token, generation and unexpired lease",async()=>{const d=db({execution_lease_until:150,execution_lease_generation:2});assert.equal((await renewTaskExecutionLease(d,{tenantId:"t1",taskId:"task1",token:"a".repeat(32),generation:2,now:100})).renewed,true);assert.match(d.calls[0].sql,/execution_lease_token=\?/);const done=await completeTaskExecutionLease(d,{tenantId:"t1",taskId:"task1",token:"a".repeat(32),generation:2,result:{ok:true},now:110});assert.equal(done.completed,true);assert.match(d.calls[1].sql,/execution_lease_generation=\?/);});
test("expired recovery atomically resets outbox or dead-letters exhausted tasks",async()=>{const d=db();const r=await recoverExpiredTaskExecutionLeases(d,{now:200});assert.deepEqual(r,{recovered:1,requeued:1,deadLettered:1});assert.equal(d.calls.length,3);assert.match(d.calls[1],/task_outbox SET status='pending'/);assert.match(d.calls[2],/status='dead'/);});
test("rejects invalid duration, tenant and stale token before DB",async()=>{const d=db();await assert.rejects(()=>claimTaskExecutionLease(d,{...base,leaseSeconds:5000}));await assert.rejects(()=>claimTaskExecutionLease(d,{...base,tenantId:"../t"}));await assert.rejects(()=>renewTaskExecutionLease(d,{tenantId:"t1",taskId:"task1",token:"bad",generation:1,now:1}));assert.equal(d.calls.length,0);});
