import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto, createHmac } from "node:crypto";
import { getAcceptanceIngestSnapshot, ingestSignedAcceptanceEvent } from "./acceptance-evidence-ingestion.js";
globalThis.crypto ||= webcrypto;
const SECRET = "test-only-secret-material-that-is-long-enough";
const HEAD = "a".repeat(40), BASE = "b".repeat(40);
function sign(timestamp, rawBody) { return createHmac("sha256",SECRET).update(timestamp+"."+rawBody).digest("hex"); }
function dbMock() {
  const rows=[];
  return { rows, prepare(sql) {
    let args=[];
    const stmt={bind(...values){args=values;return stmt;},
      async first(){const x=rows.find(r=>r.source===args[0]&&r.event_id===args[1]);return x?{
        payload_digest:x.payload_digest,pr_number:x.pr_number,head_sha:x.head_sha,base_sha:x.base_sha}:null;},
      async run(){if(rows.some(r=>r.source===args[0]&&r.event_id===args[1]))return{meta:{changes:0}};
        rows.push({source:args[0],event_id:args[1],pr_number:args[2],head_sha:args[3],base_sha:args[4],
          evidence_type:args[5],workflow_name:args[6],run_id:args[7],run_attempt:args[8],ci_status:args[9],
          workbuddy_verdict:args[10],workbuddy_comment_id:args[11],issued_at:args[12],received_at:args[13],payload_digest:args[14]});
        return{meta:{changes:1}};},
      async all(){return{results:rows.filter(r=>r.pr_number===args[0]&&r.head_sha===args[1]&&r.base_sha===args[2])
        .sort((a,b)=>b.issued_at-a.issued_at)};}};
    return stmt;
  }};
}
function envelope(overrides={}) {return {eventId:"evt-ci-1",source:"github_actions",prNumber:574,headSha:HEAD,baseSha:BASE,
  issuedAt:1000,workflow:"CI",runId:123,runAttempt:1,status:"success",...overrides};}
async function send(db,event,source="github_actions",timestamp="1000") {
  const rawBody=JSON.stringify(event);
  return ingestSignedAcceptanceEvent(db,{source,secret:SECRET,timestamp,rawBody,signature:sign(timestamp,rawBody),now:1000});
}
test("signed CI event is stored once and duplicate delivery is idempotent",async()=>{
  const db=dbMock(),event=envelope();
  assert.deepEqual(await send(db,event),{accepted:true,duplicate:false,source:"github_actions",eventId:"evt-ci-1"});
  assert.deepEqual(await send(db,event),{accepted:true,duplicate:true,source:"github_actions",eventId:"evt-ci-1"});
  assert.equal(db.rows.length,1);
});
test("CI and WorkBuddy receipts aggregate only for exact PR/head/base",async()=>{
  const db=dbMock();
  await send(db,envelope());
  await send(db,envelope({eventId:"evt-js",workflow:"Cloudflare JavaScript CI",runId:124}));
  await send(db,envelope({eventId:"evt-guard",workflow:"PR Safety Guard",runId:125}));
  await send(db,{eventId:"evt-wb",source:"workbuddy_relay",prNumber:574,headSha:HEAD,baseSha:BASE,
    issuedAt:1000,verdict:"accepted",commentId:"7933000000"},"workbuddy_relay");
  const s=await getAcceptanceIngestSnapshot(db,{prNumber:574,headSha:HEAD,baseSha:BASE});
  assert.equal(s.pythonCiStatus,"success");assert.equal(s.jsCiStatus,"success");
  assert.equal(s.safetyGuardStatus,"success");assert.equal(s.workbuddyStatus,"accepted");
  assert.equal(s.workbuddyCommentId,"7933000000");
  const other=await getAcceptanceIngestSnapshot(db,{prNumber:574,headSha:"c".repeat(40),baseSha:BASE});
  assert.equal(other.pythonCiStatus,"missing");
});
test("bad signature, stale timestamp, invalid schema and oversized body reject",async()=>{
  const db=dbMock(),rawBody=JSON.stringify(envelope());
  await assert.rejects(()=>ingestSignedAcceptanceEvent(db,{source:"github_actions",secret:SECRET,
    timestamp:"1000",rawBody,signature:"0".repeat(64),now:1000}),/signature is invalid/);
  await assert.rejects(()=>ingestSignedAcceptanceEvent(db,{source:"github_actions",secret:SECRET,
    timestamp:"1",rawBody,signature:sign("1",rawBody),now:1000}),/timestamp is out of range/);
  await assert.rejects(()=>send(db,envelope({workflow:"untrusted workflow"}), "github_actions"),/GitHub Actions evidence is invalid/);
  await assert.rejects(()=>ingestSignedAcceptanceEvent(db,{source:"github_actions",secret:SECRET,
    timestamp:"1000",rawBody:"x".repeat(65537),signature:"0".repeat(64),now:1000}),/rawBody is invalid/);
  assert.equal(db.rows.length,0);
});
test("reused event ID with different signed content is rejected",async()=>{
  const db=dbMock();await send(db,envelope());
  await assert.rejects(()=>send(db,envelope({status:"failure"})),/conflicts with different content/);
  assert.equal(db.rows.length,1);
});
