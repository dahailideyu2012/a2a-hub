import test from "node:test";
import assert from "node:assert/strict";
import {getAcceptanceCoverageSummary} from "./acceptance-coverage-summary.js";
function fakeDb(rows=[]){const calls=[];return {calls,prepare(sql){const c={sql};calls.push(c);const s={async all(){return {results:rows};}};return s;}};}
test("aggregates latest PR acceptance statuses into coverage totals",async()=>{
 const db=fakeDb([
  {final_status:"ACCEPT",python_ci_status:"success",js_ci_status:"success",safety_guard_status:"success",workbuddy_status:"accepted",pr_count:3},
  {final_status:"BLOCKED",python_ci_status:"cancelled",js_ci_status:"success",safety_guard_status:"success",workbuddy_status:"blocked",pr_count:2},
  {final_status:"REJECTED",python_ci_status:"success",js_ci_status:"success",safety_guard_status:"success",workbuddy_status:"rejected",pr_count:1}
 ]);
 const r=await getAcceptanceCoverageSummary(db);
 assert.equal(r.totalPrs,6);assert.equal(r.acceptedPrs,3);assert.equal(r.blockedPrs,2);assert.equal(r.rejectedPrs,1);
 assert.equal(r.items.length,3);assert.match(db.calls[0].sql,/NOT EXISTS/);assert.match(db.calls[0].sql,/newer.checked_at=e.checked_at AND newer.id>e.id/);
});
test("empty ledger returns stable zero coverage",async()=>{const r=await getAcceptanceCoverageSummary(fakeDb());assert.deepEqual(r,{totalPrs:0,acceptedPrs:0,blockedPrs:0,rejectedPrs:0,items:[]});});
test("unknown persisted status values are normalized to missing",async()=>{const r=await getAcceptanceCoverageSummary(fakeDb([{final_status:"mystery",python_ci_status:"???",js_ci_status:"success",safety_guard_status:"success",workbuddy_status:"accepted",pr_count:1}]));assert.equal(r.items[0].finalStatus,"missing");assert.equal(r.items[0].pythonCiStatus,"missing");assert.equal(r.totalPrs,1);});
test("query is a single read-only aggregate and excludes sensitive evidence details",async()=>{const db=fakeDb();await getAcceptanceCoverageSummary(db);assert.equal(db.calls.length,1);assert.match(db.calls[0].sql,/^SELECT e.final_status/);assert.match(db.calls[0].sql,/GROUP BY e.final_status/);assert.doesNotMatch(db.calls[0].sql,/details_json|workbuddy_comment_id|INSERT|UPDATE|DELETE/i);});
