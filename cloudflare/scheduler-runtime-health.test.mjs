import test from "node:test";
import assert from "node:assert/strict";
import {getSchedulerRuntimeHealth} from "./scheduler-runtime-health.js";
function dbMock(){
 const calls=[];
 return {calls,prepare(sql){
  const run=async args=>{calls.push({sql,args});if(sql.includes("FROM automation_tasks"))return {results:[{lane:"agent_interconnect",total_count:4,ready_count:1,blocked_count:1,leased_count:1,expired_lease_count:1,completed_count:1,failed_count:0,cancelled_count:0,last_task_update:900}]};if(sql.includes("FROM scheduler_alerts"))return {results:[{lane:"agent_interconnect",severity:"critical",open_alert_count:2}]};return {results:[{lane:"agent_interconnect",outcome:"completed",attempt_count:3},{lane:"agent_interconnect",outcome:"retry_scheduled",attempt_count:2}]};};
  return {all:()=>run([]),bind(...args){return {all:()=>run(args)};}};
 }};
}
test("runtime health combines only fixed-lane aggregates",async()=>{const db=dbMock();const r=await getSchedulerRuntimeHealth(db,{now:1000});const a=r.items[0];assert.equal(r.items.length,5);assert.equal(a.totalTasks,4);assert.equal(a.expiredLeases,1);assert.equal(a.openCriticalAlerts,2);assert.equal(a.attemptsLast24h,5);assert.equal(r.totals.totalTasks,4);assert.equal(db.calls.length,3);assert.ok(db.calls.every(x=>!(/task_key|payload_json|lease_owner|lease_token|error_code/i).test(x.sql)));});
test("invalid clock rejects before all DB queries",async()=>{const db=dbMock();await assert.rejects(()=>getSchedulerRuntimeHealth(db,{now:-1}),/now/);assert.equal(db.calls.length,0);});
