import test from "node:test";
import assert from "node:assert/strict";
import { hashApiKey, issueApiKey, authorizeApiKey, bearerToken, authenticateRequest, listApiKeys, revokeApiKey, rotateApiKey, handleApiKeyRequest } from "./api-keys.js";

function fakeDb(row = null) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return { bind(...args) {
        return {
          async run() { calls.push({ sql, args }); return { success: true }; },
          async first() { calls.push({ sql, args }); return row; },
        };
      } };
    },
  };
}

test("API key hash is deterministic and does not expose raw key", async () => {
  const key = "a2a_live_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const digest = await hashApiKey(key);
  assert.equal(digest, await hashApiKey(key));
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.notEqual(digest, key);
});

test("API key issuance stores only digest and returns secret once", async () => {
  const db = fakeDb();
  const issued = await issueApiKey(db, { tenantId: "tenant-1", label: "CI", scopes: ["agents:read", "messages:send"] }, 100);
  assert.match(issued.key, /^a2a_live_/);
  assert.equal(db.calls.length, 1);
  assert.match(db.calls[0].sql, /key_hash/);
  assert.doesNotMatch(db.calls[0].sql, /raw_key|secret/);
  assert.equal(db.calls[0].args[0], issued.id);
  assert.match(db.calls[0].args[3], /^[a-f0-9]{64}$/);
  assert.equal(db.calls[0].args.includes(issued.key), false);
});

test("API key issuance rejects invalid scopes and expiry", async () => {
  await assert.rejects(() => issueApiKey(fakeDb(), { tenantId: "t", label: "x", scopes: ["Bad Scope"] }, 100), /scopes/);
  await assert.rejects(() => issueApiKey(fakeDb(), { tenantId: "t", label: "x", expiresAt: 100 }, 100), /future/);
});

test("authorization enforces tenant active state, expiry and scopes", async () => {
  const key = "a2a_live_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const row = { key_id: "key-1", tenant_id: "tenant-1", scopes_json: '["agents:read"]', expires_at: 500, tenant_status: "active" };
  const db = fakeDb(row);
  const identity = await authorizeApiKey(db, key, ["agents:read"], 200);
  assert.deepEqual(identity, { keyId: "key-1", tenantId: "tenant-1", scopes: ["agents:read"] });
  assert.equal(db.calls.length, 2);
  assert.match(db.calls[1].sql, /last_used_at/);
  assert.equal(await authorizeApiKey(fakeDb({ ...row, tenant_status: "suspended" }), key, [], 200), null);
  assert.equal(await authorizeApiKey(fakeDb({ ...row, expires_at: 200 }), key, [], 200), null);
  assert.equal(await authorizeApiKey(fakeDb(row), key, ["messages:send"], 200), null);
});

test("bearer parser rejects malformed authorization headers", () => {
  assert.equal(bearerToken(new Request("https://x", { headers: { authorization: "Bearer abc_123" } })), "abc_123");
  assert.equal(bearerToken(new Request("https://x", { headers: { authorization: "bearer abc" } })), null);
  assert.equal(bearerToken(new Request("https://x", { headers: { authorization: "Bearer a b" } })), null);
});

test("request authentication returns 401 for missing token and identity on success", async () => {
  const noAuth = await authenticateRequest(new Request("https://x"), fakeDb());
  assert.equal(noAuth.response.status, 401);
  const key = "a2a_live_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const db = fakeDb({ key_id: "key-1", tenant_id: "tenant-1", scopes_json: '["*"]', expires_at: null, tenant_status: "active" });
  const ok = await authenticateRequest(new Request("https://x", { headers: { authorization: `Bearer ${key}` } }), db, ["agents:write"], 200);
  assert.equal(ok.ok, true);
  assert.equal(ok.identity.tenantId, "tenant-1");
});

test("API key listing returns safe tenant-scoped metadata only", async () => {
 const calls=[];
 const rows=[{id:"k1",label:"Console",key_prefix:"a2a_live_abc",scopes_json:'["agents:read"]',status:"active",created_at:1,expires_at:null,last_used_at:2}];
 const db={prepare(sql){return {bind(...args){return {async all(){calls.push({sql,args});return {results:rows};}};}};}};
 const items=await listApiKeys(db,"tenant-1");
 assert.equal(items[0].id,"k1");
 assert.deepEqual(items[0].scopes,["agents:read"]);
 assert.doesNotMatch(calls[0].sql,/key_hash/);
 assert.match(calls[0].sql,/WHERE tenant_id=\?/);
 assert.deepEqual(calls[0].args,["tenant-1"]);
});
test("API key revocation is tenant-scoped and only revokes active keys", async () => {
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {async run(){calls.push({sql,args});return {meta:{changes:1}};}};}};}};
 assert.equal(await revokeApiKey(db,"tenant-1","k1"),true);
 assert.match(calls[0].sql,/WHERE tenant_id=\? AND id=\? AND status='active'/);
 assert.deepEqual(calls[0].args,["tenant-1","k1"]);
});
test("API key HTTP creation cannot grant scopes the caller does not hold", async () => {
 const db=fakeDb();
 const denied=await handleApiKeyRequest(new Request("https://hub/v1/api-keys",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({label:"Escalate",scopes:["messages:send"]})}),db,{tenantId:"tenant-1",scopes:["keys:write","agents:read"]});
 assert.equal(denied.status,403);
 assert.equal(db.calls.length,0);
 const allowed=await handleApiKeyRequest(new Request("https://hub/v1/api-keys",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({label:"Read Agent",scopes:["agents:read"]})}),db,{tenantId:"tenant-1",scopes:["keys:write","agents:read"]});
 assert.equal(allowed.status,201);
 const payload=await allowed.json();
 assert.match(payload.key.key,/^a2a_live_/);
 assert.equal(payload.key.scopes[0],"agents:read");
});
test("API key listing and revocation enforce their scopes before database access", async () => {
 const db=fakeDb();
 const list=await handleApiKeyRequest(new Request("https://hub/v1/api-keys"),db,{tenantId:"tenant-1",scopes:[]});
 assert.equal(list.status,403);
 const revoke=await handleApiKeyRequest(new Request("https://hub/v1/api-keys/k1",{method:"DELETE"}),db,{tenantId:"tenant-1",scopes:["keys:read"]});
 assert.equal(revoke.status,403);
 assert.equal(db.calls.length,0);
});


test("API key rotation preserves scopes and expiry while replacing the old key", async () => {
 const calls = [];
 const current = {id:"old-key",label:"Automation",scopes_json:'["agents:read","tasks:read"]',expires_at:900};
 const db = {prepare(sql){return {bind(...args){return {
   async first(){calls.push({kind:"first",sql,args});return current;},
   async run(){calls.push({kind:"run",sql,args});return {meta:{changes:1}};}
 };}};}, async batch(statements){const results=[];for(const statement of statements)results.push(await statement.run());return results;}};
 const rotated = await rotateApiKey(db,"tenant-1","old-key",100);
 assert.match(rotated.key,/^a2a_live_/);
 assert.deepEqual(rotated.scopes,["agents:read","tasks:read"]);
 assert.equal(rotated.expiresAt,900);
 assert.match(calls[1].sql,/INSERT INTO api_keys/);
 assert.match(calls[1].sql,/expires_at IS NULL OR expires_at>\?/);
 assert.match(calls[2].sql,/UPDATE api_keys SET status='revoked'/);
 assert.deepEqual(calls[2].args,["tenant-1","old-key","tenant-1",rotated.id]);
});

test("API key rotation fails closed for expired or malformed keys", async () => {
 const expired = {prepare(){return {bind(){return {async first(){return {id:"k",label:"x",scopes_json:"[]",expires_at:10};}};}};}};
 assert.equal(await rotateApiKey(expired,"tenant-1","k",10),null);
 const malformed = {prepare(){return {bind(){return {async first(){return {id:"k",label:"x",scopes_json:"{}",expires_at:null};}};}};}};
 assert.equal(await rotateApiKey(malformed,"tenant-1","k",1),null);
});

test("API key rotation route requires keys:write and returns replacement secret only once", async () => {
 let called = false;
 const db = {prepare(){return {bind(){return {
   async first(){return {id:"k1",label:"Console",scopes_json:'["agents:read"]',expires_at:null};},
   async run(){called=true;return {meta:{changes:1}};}
 };}};}, async batch(statements){const results=[];for(const statement of statements)results.push(await statement.run());return results;}};
 const denied = await handleApiKeyRequest(new Request("https://hub/v1/api-keys/k1/rotate",{method:"POST"}),db,{tenantId:"tenant-1",scopes:["keys:read"]});
 assert.equal(denied.status,403);
 assert.equal(called,false);
 const allowed = await handleApiKeyRequest(new Request("https://hub/v1/api-keys/k1/rotate",{method:"POST"}),db,{tenantId:"tenant-1",scopes:["keys:write"]});
 assert.equal(allowed.status,201);
 const body = await allowed.json();
 assert.match(body.key.key,/^a2a_live_/);
 assert.deepEqual(body.key.scopes,["agents:read"]);
 assert.equal(called,true);
});
