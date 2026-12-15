import test from "node:test";
import assert from "node:assert/strict";
import { rotateApiKey, handleApiKeyRotationRequest } from "./api-key-rotation.js";

function dbMock(results = [{meta:{changes:1}},{meta:{changes:1}},{meta:{changes:1}}]) {
 const calls=[];
 return {calls,prepare(sql){return {sql,args:[],bind(...args){this.args=args;return this;}};},async batch(statements){calls.push(...statements.map(s=>({sql:s.sql,args:s.args})));return results;}};
}

test("rotation atomically inserts replacement, revokes prior key and audits without storing raw secret", async()=>{
 const db=dbMock();
 const out=await rotateApiKey(db,{tenantId:"tenant-1",keyId:"key-old",actorKeyId:"key-actor"},123);
 assert.match(out.key,/^a2a_live_[A-Za-z0-9_-]+$/);
 const encoded=out.key.slice("a2a_live_".length).replace(/-/g,"+").replace(/_/g,"/");
 assert.equal(atob(encoded + "=".repeat((4-encoded.length%4)%4)).length,32);
 assert.equal(out.previousKeyRevoked,true);
 assert.equal(db.calls.length,3);
 assert.match(db.calls[0].sql,/old\.tenant_id=\? AND old\.id=\? AND old\.status='active'/);
 assert.match(db.calls[0].sql,/old\.expires_at IS NULL OR old\.expires_at>\?/);
 assert.equal(db.calls[0].args.includes(out.key),false);
 assert.match(db.calls[1].sql,/SET status='revoked'/);
 assert.match(db.calls[2].sql,/api_key\.rotated/);
 assert.equal(db.calls[2].args.includes(out.key),false);
});

test("rotation rejects tenant mismatch or expired key when conditional insert affects no rows", async()=>{
 const db=dbMock([{meta:{changes:0}},{meta:{changes:0}},{meta:{changes:0}}]);
 await assert.rejects(()=>rotateApiKey(db,{tenantId:"tenant-1",keyId:"key-foreign"},123),e=>e.code==="api_key_not_rotatable");
});

test("rotation route checks write scope before database access",async()=>{
 const db=dbMock();
 const response=await handleApiKeyRotationRequest(new Request("https://hub/v1/api-keys/key-1/rotate",{method:"POST"}),db,{tenantId:"tenant-1",scopes:["keys:read"]},"key-1");
 assert.equal(response.status,403);
 assert.equal(db.calls.length,0);
});

test("rotation route returns replacement credential only once after success",async()=>{
 const db=dbMock();
 const response=await handleApiKeyRotationRequest(new Request("https://hub/v1/api-keys/key-1/rotate",{method:"POST"}),db,{tenantId:"tenant-1",keyId:"actor",scopes:["keys:write"]},"key-1");
 assert.equal(response.status,201);
 const body=await response.json();
 assert.match(body.key.key,/^a2a_live_/);
 assert.equal(body.key.previousKeyRevoked,true);
});

test("rotation grace period expires the previous key after a bounded overlap", async () => {
 const db=dbMock();
 const out=await rotateApiKey(db,{tenantId:"tenant-1",keyId:"key-old",actorKeyId:"key-actor",graceSeconds:3600},123);
 assert.equal(out.previousKeyRevoked,false);
 assert.equal(out.previousKeyGraceSeconds,3600);
 assert.match(db.calls[1].sql,/SET expires_at=CASE WHEN expires_at IS NULL OR expires_at>\?/);
 assert.deepEqual(db.calls[1].args,[3723,3723,"tenant-1","key-old","tenant-1",out.id]);
 assert.match(db.calls[2].sql,/api_key\.rotated/);
 assert.equal(db.calls[2].args.some(value=>String(value).includes("graceSeconds")),true);
});

test("rotation rejects grace periods above seven days before writing", async () => {
 const db=dbMock();
 await assert.rejects(()=>rotateApiKey(db,{tenantId:"tenant-1",keyId:"key-old",graceSeconds:604801},123),/between 0 and 604800/);
 assert.equal(db.calls.length,0);
});

test("rotation HTTP accepts an explicit grace period and rejects unknown body fields", async () => {
 const db=dbMock();
 const response=await handleApiKeyRotationRequest(new Request("https://hub/v1/api-keys/key-1/rotate",{
  method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({graceSeconds:600}),
 }),db,{tenantId:"tenant-1",keyId:"actor",scopes:["keys:write"]},"key-1");
 assert.equal(response.status,201);
 assert.equal((await response.json()).key.previousKeyGraceSeconds,600);
 const invalidDb=dbMock();
 const invalid=await handleApiKeyRotationRequest(new Request("https://hub/v1/api-keys/key-1/rotate",{
  method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({unexpected:true}),
 }),invalidDb,{tenantId:"tenant-1",scopes:["keys:write"]},"key-1");
 assert.equal(invalid.status,400);
 assert.equal(invalidDb.calls.length,0);
});

test("rotation HTTP rejects malformed JSON, null grace and oversized bodies before DB writes", async () => {
 for (const body of ["{", JSON.stringify({graceSeconds:null}), "x".repeat(4097)]) {
  const db=dbMock();
  const response=await handleApiKeyRotationRequest(new Request("https://hub/v1/api-keys/key-1/rotate",{
   method:"POST",headers:{"content-type":"application/json"},body,
  }),db,{tenantId:"tenant-1",scopes:["keys:write"]},"key-1");
  assert.ok([400,413].includes(response.status));
  assert.equal(db.calls.length,0);
 }
});
