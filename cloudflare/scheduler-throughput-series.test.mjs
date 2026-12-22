import test from "node:test";
import assert from "node:assert/strict";
import {getSchedulerThroughputSeries,MAX_DAYS} from "./scheduler-throughput-series.js";
function fakeDb(rows=[]){const calls=[];return {calls,prepare(sql){const c={sql,args:[]};calls.push(c);const s={bind(...args){c.args=args;return s;},async all(){return {results:rows};}};return s;}};}
test("returns ordered UTC daily attempt series and totals",async()=>{
 const db=fakeDb([
  {day:"2026-12-20",lane:"agent_interconnect",outcome:"completed",attempt_count:3},
  {day:"2026-12-21",lane:"security_permissions",outcome:"retry_scheduled",attempt_count:2},
  {day:"2026-12-21",lane:"billing_operations",outcome:"terminal_failure",attempt_count:1}
 ]);
 const r=await getSchedulerThroughputSeries(db,{now:1000000,days:7});
 assert.deepEqual(db.calls[0].args,[1000000-7*86400,1000000]);
 assert.equal(r.timezone,"UTC");assert.equal(r.totals.attempts,6);assert.equal(r.totals.completed,3);
 assert.equal(r.totals.retries,2);assert.equal(r.totals.terminalFailures,1);assert.equal(r.items.length,3);
});
test("empty history returns stable zero totals",async()=>{const r=await getSchedulerThroughputSeries(fakeDb(),{now:1000,days:1});assert.equal(r.items.length,0);assert.equal(r.totals.attempts,0);});
test("unknown lanes, outcomes and malformed days are ignored",async()=>{const r=await getSchedulerThroughputSeries(fakeDb([{day:"bad",lane:"agent_interconnect",outcome:"completed",attempt_count:99},{day:"2026-12-20",lane:"other",outcome:"completed",attempt_count:99},{day:"2026-12-20",lane:"agent_interconnect",outcome:"unknown",attempt_count:99}]),{now:1000,days:1});assert.equal(r.totals.attempts,0);});
test("invalid time windows fail before database access",async()=>{for(const opts of [{now:-1},{now:1.5},{days:0},{days:MAX_DAYS+1},{days:1.5}]){const db=fakeDb();await assert.rejects(()=>getSchedulerThroughputSeries(db,{now:1000,days:7,...opts}));assert.equal(db.calls.length,0);}});
test("uses one parameterized read-only aggregate and no task secrets",async()=>{const db=fakeDb();await getSchedulerThroughputSeries(db,{now:1000,days:1});assert.equal(db.calls.length,1);assert.match(db.calls[0].sql,/^SELECT strftime/);assert.match(db.calls[0].sql,/GROUP BY day,lane,outcome/);assert.doesNotMatch(db.calls[0].sql,/task_key|payload|lease_token|error_code|INSERT|UPDATE|DELETE/i);});
