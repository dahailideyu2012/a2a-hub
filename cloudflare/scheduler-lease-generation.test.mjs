import test from "node:test";
import assert from "node:assert/strict";
import { renewAutomationTaskLeaseFenced, completeAutomationTaskFenced } from "./scheduler-lease-generation.js";
function db(row=null,changes=1){const calls=[];return {calls,prepare(sql){return{bind(...args){return{first:async()=>{calls.push({sql,args});return row;},run:async()=>{calls.push({sql,args});return{meta:{changes}};}};}};}};}
test("renews only the exact active lease generation and advances its fence",async()=>{
 const d=db({lease_generation:8,lease_expires_at:220});
 const r=await renewAutomationTaskLeaseFenced(d,"task-1","a".repeat(32),7,100,120);
 assert.deepEqual(r,{renewed:true,generation:8,leaseExpiresAt:220});
 assert.match(d.calls[0].sql,/lease_generation=\? AND lease_expires_at>\?/);
});
test("reports lost lease when generation or token no longer matches",async()=>{
 assert.deepEqual(await renewAutomationTaskLeaseFenced(db(null),"task-1","a".repeat(32),7,100,120),{renewed:false,reason:"lease_lost"});
 assert.equal(await completeAutomationTaskFenced(db(null,0),"task-1","a".repeat(32),7,100),false);
});
test("completion SQL is fenced by token, generation, state and expiry",async()=>{
 const d=db(null,1);
 assert.equal(await completeAutomationTaskFenced(d,"task-1","a".repeat(32),7,100),true);
 assert.match(d.calls[0].sql,/lease_token=\? AND lease_generation=\? AND lease_expires_at>\?/);
});
test("rejects invalid generation, token and lease bounds",async()=>{
 await assert.rejects(()=>renewAutomationTaskLeaseFenced(db(),"task-1","bad",0,100,120),/lease identity|generation/);
 await assert.rejects(()=>renewAutomationTaskLeaseFenced(db(),"task-1","a".repeat(32),1,100,5),/leaseSeconds/);
});
