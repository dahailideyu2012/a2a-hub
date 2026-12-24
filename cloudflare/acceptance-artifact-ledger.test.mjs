import test from "node:test";
import assert from "node:assert/strict";
import { appendAcceptanceArtifacts, listAcceptanceArtifacts } from "./acceptance-artifact-ledger.js";
const artifact={key:"python-ci",sha256:"a".repeat(64),size:42,mediaType:"application/json"};
function db(){const calls=[];return{calls,prepare(sql){return{bind(...args){return{all:async()=>({results:[{artifact_key:"python-ci",sha256:"a".repeat(64),size_bytes:42,media_type:"application/json",observed_at:10}]}),};}};},async batch(stmts){calls.push(stmts.map(s=>s));return stmts.map(()=>({meta:{changes:1}}));}};}
test("appends a bounded artifact manifest through one D1 batch",async()=>{
 const d=db();const r=await appendAcceptanceArtifacts(d,{evidenceId:1,artifacts:[artifact],observedAt:10});
 assert.deepEqual(r,{evidenceId:1,inserted:1,artifactCount:1});
 assert.equal(d.calls.length,1);
});
test("lists artifact evidence in canonical key order",async()=>{
 const rows=await listAcceptanceArtifacts(db(),1);assert.equal(rows[0].key,"python-ci");assert.equal(rows[0].size,42);
});
test("rejects malformed hashes, duplicate keys, invalid media types and missing evidence identity",async()=>{
 await assert.rejects(()=>appendAcceptanceArtifacts(db(),{evidenceId:0,artifacts:[artifact]}),/evidenceId/);
 await assert.rejects(()=>appendAcceptanceArtifacts(db(),{evidenceId:1,artifacts:[artifact,{...artifact}]}),/duplicate/);
 await assert.rejects(()=>appendAcceptanceArtifacts(db(),{evidenceId:1,artifacts:[{...artifact,sha256:"bad"}]}),/identity/);
 await assert.rejects(()=>appendAcceptanceArtifacts(db(),{evidenceId:1,artifacts:[{...artifact,mediaType:"bad"}]}),/media type/);
});
