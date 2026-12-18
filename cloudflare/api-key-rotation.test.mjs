import test from "node:test";
import assert from "node:assert/strict";
import { rotateApiKey, handleApiKeyRotationRequest } from "./api-key-rotation.js";

function dbMock(results = [{meta:{changes:1}},{meta:{changes:1}},{meta:{changes:1}}], targetScopes = JSON.stringify(["tasks:read","usage:read"])) {
 const calls=[];
 return {calls,prepare(sql){return {sql,args:[],bind(...args){this.args=args;return this;},async first(){calls.push({sql,args:this.args});return targetScopes===null?null:{scopes_json:targetScopes};}};},async batch(statements){calls.push(...statements.map(s=>({sql:s.sql,args:s.args})));return results;}};
}

test("rotation atomically inserts replacement, revokes prior key and audits without storing raw secret", async()=>{
 const db=dbMock();
 const out=await rotateApiKey(db,{tenantId:"tenant-1",keyId:"key-old",actorKeyId:"key-actor",actorScopes:["*"]},123);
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
 await assert.rejects(()=>rotateApiKey(db,{tenantId:"tenant-1",keyId:"key-foreign",actorScopes:["*"]},123),e=>e.code==="api_key_not_rotatable");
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


test("rotation can replace scopes with a normalized least-privilege set", async () => {
 const db=dbMock();
 await rotateApiKey(db,{tenantId:"tenant-1",keyId:"key-old",scopes:["tasks:read","tasks:read","agents:read"],actorScopes:["tasks:read","agents:read"]},123);
 assert.equal(db.calls[0].args[3], JSON.stringify(["agents:read","tasks:read"]));
 assert.match(db.calls[0].sql,/COALESCE\(\?,old\.scopes_json\)/);
 const audit=JSON.parse(db.calls[2].args[3]);
 assert.deepEqual(audit.scopes,["agents:read","tasks:read"]);
});

test("rotation rejects invalid replacement scopes before any database batch", async () => {
 const db=dbMock();
 await assert.rejects(()=>rotateApiKey(db,{tenantId:"tenant-1",keyId:"key-old",scopes:["bad scope"],actorScopes:["*"]},123),/valid scope/);
 assert.equal(db.calls.length,0);
});

test("rotation route permits narrowing scopes but blocks escalation without keys:admin", async () => {
 const narrowedDb=dbMock();
 const narrowed=await handleApiKeyRotationRequest(new Request("https://hub/v1/api-keys/key-1/rotate",{
   method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({scopes:["tasks:read"]}),
 }),narrowedDb,{tenantId:"tenant-1",keyId:"actor",scopes:["keys:write","tasks:read"]},"key-1");
 assert.equal(narrowed.status,201);
 assert.equal(narrowedDb.calls[0].args[3],JSON.stringify(["tasks:read"]));

 const deniedDb=dbMock();
 const denied=await handleApiKeyRotationRequest(new Request("https://hub/v1/api-keys/key-1/rotate",{
   method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({scopes:["*"]}),
 }),deniedDb,{tenantId:"tenant-1",keyId:"actor",scopes:["keys:write","tasks:read"]},"key-1");
 assert.equal(denied.status,403);
 assert.equal(deniedDb.calls.length,0);
});

test("rotation route rejects unknown body fields before database access", async () => {
 const db=dbMock();
 const response=await handleApiKeyRotationRequest(new Request("https://hub/v1/api-keys/key-1/rotate",{
   method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({label:"new label"}),
 }),db,{tenantId:"tenant-1",scopes:["keys:write"]},"key-1");
 assert.equal(response.status,400);
 assert.equal(db.calls.length,0);
});

test("rotation supports a bounded admin-only grace window without extending an earlier expiry", async () => {
 const db=dbMock();
 const out=await rotateApiKey(db,{tenantId:"tenant-1",keyId:"key-old",actorScopes:["keys:admin"],gracePeriodSeconds:120},123);
 assert.equal(out.previousKeyRevoked,false);
 assert.equal(out.previousKeyGracePeriodSeconds,120);
 assert.match(db.calls[1].sql,/SET expires_at=CASE WHEN expires_at IS NULL OR expires_at>\? THEN \? ELSE expires_at END/);
 assert.deepEqual(db.calls[1].args,[243,243,"tenant-1","key-old",123,"tenant-1",out.id]);
 const metadata=JSON.parse(db.calls[2].args[3]);
 assert.equal(metadata.gracePeriodSeconds,120);
});
test("rotation rejects grace with scope changes and out-of-range windows before DB", async () => {
 const db=dbMock();
 await assert.rejects(()=>rotateApiKey(db,{tenantId:"tenant-1",keyId:"key-old",actorScopes:["keys:admin"],gracePeriodSeconds:30,scopes:["tasks:read"]},123),/scope changes require immediate rotation/);
 await assert.rejects(()=>rotateApiKey(db,{tenantId:"tenant-1",keyId:"key-old",actorScopes:["keys:admin"],gracePeriodSeconds:3601},123),/0 to 3600/);
 assert.equal(db.calls.length,0);
});
test("rotation route restricts grace windows to keys:admin and accepts admin grace", async () => {
 const deniedDb=dbMock();
 const denied=await handleApiKeyRotationRequest(new Request("https://hub/v1/api-keys/key-1/rotate",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({gracePeriodSeconds:30})}),deniedDb,{tenantId:"tenant-1",scopes:["keys:write"]},"key-1");
 assert.equal(denied.status,403);
 assert.equal(deniedDb.calls.length,0);
 const adminDb=dbMock();
 const allowed=await handleApiKeyRotationRequest(new Request("https://hub/v1/api-keys/key-1/rotate",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({gracePeriodSeconds:30})}),adminDb,{tenantId:"tenant-1",scopes:["keys:write","keys:admin"]},"key-1");
 assert.equal(allowed.status,201);
 assert.equal((await allowed.json()).key.previousKeyRevoked,false);
});


test("delegated rotation with omitted scopes intersects target scopes and fails closed", async () => {
 const db=dbMock(undefined,JSON.stringify(["keys:admin","tasks:read","usage:read","*"]));
 await rotateApiKey(db,{tenantId:"tenant-1",keyId:"target-key",actorKeyId:"actor",actorScopes:["keys:write","usage:read"]},123);
 const lookup=db.calls.find(x=>x.sql?.includes("SELECT old.scopes_json FROM api_keys old"));
 assert.ok(lookup);
 assert.deepEqual(lookup.args,["tenant-1","target-key",123]);
 const insert=db.calls.find(x=>x.sql?.includes("INSERT INTO api_keys"));
 assert.ok(insert);
 assert.equal(insert.args[3],JSON.stringify(["usage:read"]));

 const missing=dbMock(undefined,null);
 await assert.rejects(()=>rotateApiKey(missing,{tenantId:"tenant-1",keyId:"missing",actorScopes:["keys:write"]},123),e=>e.code==="api_key_not_rotatable");
 assert.equal(missing.calls.some(x=>x.sql?.includes("INSERT INTO api_keys")),false);

 const malformed=dbMock(undefined,"not-json");
 await assert.rejects(()=>rotateApiKey(malformed,{tenantId:"tenant-1",keyId:"corrupt",actorScopes:["keys:write"]},123),e=>e.code==="api_key_scope_state_invalid");
 assert.equal(malformed.calls.some(x=>x.sql?.includes("INSERT INTO api_keys")),false);
});

test("REST rotation with omitted scopes delegates only the caller's intersection", async () => {
 const db=dbMock(undefined,JSON.stringify(["keys:admin","tasks:read","usage:read","*"]));
 const response=await handleApiKeyRotationRequest(new Request("https://hub/v1/api-keys/key-1/rotate",{method:"POST"}),db,
   {tenantId:"tenant-1",keyId:"actor",scopes:["keys:write","usage:read"]},"key-1");
 assert.equal(response.status,201);
 const insert=db.calls.find(x=>x.sql?.includes("INSERT INTO api_keys"));
 assert.equal(insert.args[3],JSON.stringify(["usage:read"]));

 const malformed=dbMock(undefined,"{broken");
 const rejected=await handleApiKeyRotationRequest(new Request("https://hub/v1/api-keys/key-1/rotate",{method:"POST"}),malformed,
   {tenantId:"tenant-1",keyId:"actor",scopes:["keys:write"]},"key-1");
 assert.equal(rejected.status,409);
 assert.equal(malformed.calls.some(x=>x.sql?.includes("INSERT INTO api_keys")),false);
});
