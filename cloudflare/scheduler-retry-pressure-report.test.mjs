import test from "node:test";
import assert from "node:assert/strict";
import { getAutomationRetryPressureReport, LANES, MAX_WINDOW_SECONDS } from "./scheduler-retry-pressure-report.js";
function fakeDb(rows=[]) { const calls=[]; return { calls, prepare(sql) { const c={sql,args:[]}; calls.push(c); const s={bind(...args){c.args=args;return s;},async all(){return {results:rows};}}; return s; } }; }
test("reports retry pressure by all five lanes in a bounded window", async()=>{
 const db=fakeDb([
  {lane:"agent_interconnect",outcome:"retry_scheduled",attempt_count:3,first_finished_at:700,last_finished_at:900},
  {lane:"agent_interconnect",outcome:"lease_expired",attempt_count:2,first_finished_at:750,last_finished_at:950},
  {lane:"security_permissions",outcome:"completed",attempt_count:4,first_finished_at:800,last_finished_at:990},
  {lane:"billing_operations",outcome:"terminal_failure",attempt_count:1,first_finished_at:850,last_finished_at:850}
 ]);
 const r=await getAutomationRetryPressureReport(db,{now:1000,windowSeconds:300});
 assert.deepEqual(db.calls[0].args,[700,1000]); assert.equal(r.lanes.length,5); assert.deepEqual(r.lanes.map(x=>x.lane),[...LANES]);
 assert.equal(r.totals.attempts,10); assert.equal(r.totals.retries,5); assert.equal(r.totals.terminalFailures,1); assert.equal(r.totals.leaseExpirations,2);
 assert.equal(r.lanes[0].firstAttemptAt,700); assert.equal(r.lanes[0].lastAttemptAt,950);
});
test("empty history has stable zero values",async()=>{const r=await getAutomationRetryPressureReport(fakeDb(),{now:100,windowSeconds:60});assert.equal(r.totals.attempts,0);assert.equal(r.lanes.length,5);assert.equal(r.lanes[4].lastAttemptAt,null);});
test("unknown persisted lanes and outcomes are ignored",async()=>{const r=await getAutomationRetryPressureReport(fakeDb([{lane:"unknown",outcome:"retry_scheduled",attempt_count:99},{lane:"agent_interconnect",outcome:"unknown",attempt_count:88}]),{now:100,windowSeconds:60});assert.equal(r.totals.attempts,0);});
test("invalid options fail before database access",async()=>{for(const opts of [{now:-1},{now:1.5},{now:Number.MAX_SAFE_INTEGER+1},{windowSeconds:59},{windowSeconds:MAX_WINDOW_SECONDS+1},{windowSeconds:1.5}]){const db=fakeDb();await assert.rejects(()=>getAutomationRetryPressureReport(db,{now:100,windowSeconds:60,...opts}));assert.equal(db.calls.length,0);}});
test("uses one parameterized read-only aggregate without sensitive fields",async()=>{const db=fakeDb();await getAutomationRetryPressureReport(db,{now:100,windowSeconds:60});assert.equal(db.calls.length,1);assert.match(db.calls[0].sql,/^SELECT lane,outcome,COUNT/);assert.match(db.calls[0].sql,/GROUP BY lane,outcome ORDER BY lane,outcome$/);assert.doesNotMatch(db.calls[0].sql,/INSERT|UPDATE|DELETE|task_key|payload|lease_token|lease_owner|error_code/i);});
