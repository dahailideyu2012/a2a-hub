import test from "node:test";
import assert from "node:assert/strict";
import {getSchedulerAlertStateSummary,LANES} from "./scheduler-alert-state-summary.js";
function fakeDb(rows=[]){const calls=[];return {calls,prepare(sql){const c={sql,args:[]};calls.push(c);const s={bind(...args){c.args=args;return s;},async all(){return {results:rows};}};return s;}};}
test("returns a complete five-lane alert state matrix and totals",async()=>{
 const db=fakeDb([
  {lane:"agent_interconnect",severity:"critical",state:"open",alert_count:2,occurrence_count:5,latest_seen_at:900},
  {lane:"security_permissions",severity:"warning",state:"resolved",alert_count:1,occurrence_count:3,latest_seen_at:800}
 ]);
 const r=await getSchedulerAlertStateSummary(db);
 assert.equal(r.items.length,20);assert.equal(r.totals.alerts,3);assert.equal(r.totals.occurrences,8);
 assert.equal(r.totals.openAlerts,2);assert.equal(r.totals.criticalOpenAlerts,2);
 assert.equal(r.items[1].latestSeenAt,900);assert.equal(r.items[19].alertCount,0);
 assert.deepEqual(db.calls[0].args,[null,null,null,null,null,null]);
});
test("filters narrow output and remain bound parameters",async()=>{
 const db=fakeDb([{lane:"agent_interconnect",severity:"critical",state:"open",alert_count:1,occurrence_count:2,latest_seen_at:100}]);
 const r=await getSchedulerAlertStateSummary(db,{lane:"agent_interconnect",severity:"critical",state:"open"});
 assert.equal(r.items.length,1);assert.deepEqual(db.calls[0].args,["agent_interconnect","agent_interconnect","critical","critical","open","open"]);
});
test("empty table returns a stable zero matrix",async()=>{const r=await getSchedulerAlertStateSummary(fakeDb());assert.equal(r.items.length,20);assert.equal(r.totals.alerts,0);assert.equal(r.totals.criticalOpenAlerts,0);});
test("invalid filters fail before database access",async()=>{for(const opts of [{lane:"unknown"},{severity:"urgent"},{state:"deleted"}]){const db=fakeDb();await assert.rejects(()=>getSchedulerAlertStateSummary(db,opts));assert.equal(db.calls.length,0);}});
test("uses one read-only projection and never selects alert keys",async()=>{const db=fakeDb();await getSchedulerAlertStateSummary(db);assert.equal(db.calls.length,1);assert.match(db.calls[0].sql,/^SELECT lane,severity,state,COUNT/);assert.doesNotMatch(db.calls[0].sql,/alert_key|INSERT|UPDATE|DELETE/i);});
