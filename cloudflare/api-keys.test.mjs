import test from "node:test";
import assert from "node:assert/strict";
import { hashApiKey, issueApiKey, authorizeApiKey, bearerToken, authenticateRequest, listApiKeys, revokeApiKey, handleApiKeyRequest } from "./api-keys.js";

function fakeDb(row = null, changes = 1) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return {
        sql,
        args: [],
        bind(...args) { this.args = args; return this; },
        async run() { calls.push({ sql, args: this.args }); return { success: true, meta: { changes } }; },
        async first() { calls.push({ sql, args: this.args }); return row; },
      };
    },
    async batch(statements) {
      calls.push(...statements.map((statement) => ({ sql: statement.sql, args: statement.args })));
      return statements.map(() => ({ success: true, meta: { changes } }));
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
  assert.equal(db.calls.length, 2);
  assert.match(db.calls[0].sql, /key_hash/);
  assert.doesNotMatch(db.calls[0].sql, /raw_key|secret/);
  assert.equal(db.calls[0].args[0], issued.id);
  assert.match(db.calls[0].args[3], /^[a-f0-9]{64}$/);
  assert.equal(db.calls[0].args.includes(issued.key), false);
  assert.match(db.calls[1].sql, /api_key.created/);
  assert.match(db.calls[1].sql, /changes\(\)=1/);
  assert.equal(db.calls[1].args[2], issued.id);
  assert.equal(db.calls[1].args.includes(issued.key), false);
  assert.equal(db.calls[1].args.includes(db.calls[0].args[3]), false);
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
  assert.match(db.calls[1].sql, /status='active'/);
  assert.match(db.calls[1].sql, /expires_at IS NULL OR expires_at>\?/);
  assert.match(db.calls[1].sql, /t.status='active'/);
  assert.equal(await authorizeApiKey(fakeDb({ ...row, tenant_status: "suspended" }), key, [], 200), null);
  assert.equal(await authorizeApiKey(fakeDb({ ...row, expires_at: 200 }), key, [], 200), null);
  assert.equal(await authorizeApiKey(fakeDb(row), key, ["messages:send"], 200), null);
});

test("authorization fails closed when the key is revoked or tenant suspended after lookup", async () => {
  const key = "a2a_live_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const row = {
    key_id: "key-raced",
    tenant_id: "tenant-1",
    scopes_json: '["agents:read"]',
    expires_at: null,
    tenant_status: "active",
  };
  const db = fakeDb(row, 0);
  assert.equal(await authorizeApiKey(db, key, ["agents:read"], 200), null);
  assert.equal(db.calls.length, 2);
  assert.match(db.calls[1].sql, /WHERE id=\? AND tenant_id=\? AND key_hash=\?/);
  assert.match(db.calls[1].sql, /status='active'/);
  assert.match(db.calls[1].sql, /EXISTS \(SELECT 1 FROM tenants/);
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
 const result=await listApiKeys(db,"tenant-1");
 assert.equal(result.items[0].id,"k1");
 assert.deepEqual(result.items[0].scopes,["agents:read"]);
 assert.equal(result.nextCursor,null);
 assert.doesNotMatch(calls[0].sql,/key_hash/);
 assert.match(calls[0].sql,/WHERE tenant_id=\?/);
 assert.match(calls[0].sql,/ORDER BY created_at DESC,id DESC LIMIT \?/);
 assert.deepEqual(calls[0].args,["tenant-1","","",null,null,null,null,51]);
});

test("API key listing uses a tenant-bound stable cursor and limit-plus-one lookahead", async () => {
 const calls=[];
 const rows=[
  {id:"k1",label:"One",key_prefix:"p1",scopes_json:"[]",status:"active",created_at:30},
  {id:"k2",label:"Two",key_prefix:"p2",scopes_json:"[]",status:"active",created_at:20},
  {id:"k3",label:"Three",key_prefix:"p3",scopes_json:"[]",status:"active",created_at:10},
 ];
 const db={prepare(sql){return {bind(...args){return {
  async first(){calls.push({sql,args});return {id:"cursor-0",created_at:40};},
  async all(){calls.push({sql,args});return {results:rows};},
 };}};}};
 const result=await listApiKeys(db,"tenant-1",{limit:2,after:"cursor-0"});
 assert.deepEqual(result.items.map((item)=>item.id),["k1","k2"]);
 assert.equal(result.nextCursor,"k2");
 assert.match(calls[0].sql,/WHERE tenant_id=\? AND id=\?/);
 assert.deepEqual(calls[0].args,["tenant-1","cursor-0","","",null,null,null,null]);
 assert.match(calls[1].sql,/created_at<\? OR \(created_at=\? AND id<\?\)/);
 assert.match(calls[1].sql,/WHERE tenant_id=\?/);
 assert.deepEqual(calls[1].args,["tenant-1","","",null,null,null,null,40,40,"cursor-0",3]);
 assert.doesNotMatch(calls[1].sql,/key_hash/);
});

test("API key list rejects malformed cursors and limits", async () => {
 await assert.rejects(()=>listApiKeys(fakeDb(),"tenant-1",{limit:0}),/1-100/);
 await assert.rejects(()=>listApiKeys(fakeDb(),"tenant-1",{limit:101}),/1-100/);
 await assert.rejects(()=>listApiKeys(fakeDb(),"tenant-1",{limit:1.5}),/1-100/);
 await assert.rejects(()=>listApiKeys(fakeDb(),"tenant-1",{after:"../other"}),/cursor/);
});

test("API key list HTTP route rejects duplicate, empty and unknown query parameters before DB access", async () => {
 for (const query of [
  "limit=1&limit=2",
  "after=",
  "limit=",
  "unknown=1",
  "limit=0",
  "limit=101",
  "limit=1.5",
 ]) {
  const db=fakeDb();
  const response=await handleApiKeyRequest(
   new Request("https://hub/v1/api-keys?"+query),
   db,
   {tenantId:"tenant-1",scopes:["keys:read"]},
  );
  assert.equal(response.status,400,query);
  assert.equal(db.calls.length,0,query);
 }
});
test("API key revocation is tenant-scoped and atomically audited", async () => {
 const db=fakeDb();
 assert.equal(await revokeApiKey(db,"tenant-1","k1","actor-1",123),true);
 assert.equal(db.calls.length,2);
 assert.match(db.calls[0].sql,/WHERE tenant_id=\? AND id=\? AND status='active'/);
 assert.deepEqual(db.calls[0].args,["tenant-1","k1"]);
 assert.match(db.calls[1].sql,/api_key.revoked/);
 assert.match(db.calls[1].sql,/status='revoked' AND changes\(\)=1/);
 assert.deepEqual(db.calls[1].args.slice(1,3),["actor-1","k1"]);
});

test("API key revocation does not append an audit event when no active key was changed", async () => {
 const db=fakeDb(null,0);
 assert.equal(await revokeApiKey(db,"tenant-1","missing","actor-1",123),false);
 assert.equal(db.calls.length,2);
 assert.equal(db.calls[1].args[2],"missing");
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


test("API key listing filters by status and binds the status to cursor lookup and page query", async () => {
 const calls=[];
 const rows=[{id:"k-active",label:"Active",key_prefix:"p",scopes_json:"[]",status:"active",created_at:10}];
 const db={prepare(sql){return {bind(...args){return {
  async first(){calls.push({sql,args});return {id:"cursor-1",created_at:20};},
  async all(){calls.push({sql,args});return {results:rows};},
 };}};}};
 const result=await listApiKeys(db,"tenant-1",{limit:5,after:"cursor-1",status:"active"});
 assert.equal(result.items[0].status,"active");
 assert.match(calls[0].sql,/tenant_id=\? AND id=\? AND \(\?='' OR status=\?\)/);
 assert.deepEqual(calls[0].args,["tenant-1","cursor-1","active","active",null,null,null,null]);
 assert.ok(calls[1].sql.includes("tenant_id=? AND (?='' OR status=?)"));
 assert.ok(calls[1].sql.includes("expires_at>=?"));
 assert.ok(calls[1].sql.includes("created_at<? OR (created_at=? AND id<?)"));
 assert.deepEqual(calls[1].args,["tenant-1","active","active",null,null,null,null,20,20,"cursor-1",6]);
 await assert.rejects(()=>listApiKeys(db,"tenant-1",{status:"expired"}),/status is invalid/);
});

test("API key HTTP listing accepts only supported status filters", async () => {
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {async all(){calls.push({sql,args});return {results:[]};}};}};}};
 const ok=await handleApiKeyRequest(new Request("https://hub/v1/api-keys?status=revoked"),db,{tenantId:"tenant-1",scopes:["keys:read"]});
 assert.equal(ok.status,200);
 assert.ok(calls[0].sql.includes("status"));
 const bad=await handleApiKeyRequest(new Request("https://hub/v1/api-keys?status=expired"),db,{tenantId:"tenant-1",scopes:["keys:read"]});
 assert.equal(bad.status,400);
 assert.equal(calls.length,1);
});


test("API key expiry window is bound identically to cursor and page queries", async () => {
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {
  async first(){calls.push({sql,args});return {id:"cursor-0",created_at:40};},
  async all(){calls.push({sql,args});return {results:[{id:"k1",label:"Key",key_prefix:"p",scopes_json:"[]",status:"active",created_at:30,expires_at:200}]};},
 };}};}};
 const result=await listApiKeys(db,"tenant-1",{limit:1,after:"cursor-0",status:"active",expiresAfter:100,expiresBefore:500});
 assert.equal(result.items[0].expiresAt,200);
 assert.ok(calls[0].sql.includes("expires_at>=?"));
 assert.ok(calls[0].sql.includes("expires_at<?"));
 assert.deepEqual(calls[0].args,["tenant-1","cursor-0","active","active",100,100,500,500]);
 assert.ok(calls[1].sql.includes("expires_at>=?"));
 assert.ok(calls[1].sql.includes("expires_at<?"));
 assert.ok(calls[1].sql.includes("ORDER BY created_at DESC,id DESC"));
 assert.deepEqual(calls[1].args,["tenant-1","active","active",100,100,500,500,40,40,"cursor-0",2]);
});

test("API key expiry window rejects invalid bounds before database access", async () => {
 const db=fakeDb();
 for(const options of [
  {expiresAfter:-1},{expiresBefore:1.5},{expiresAfter:500,expiresBefore:100},
  {expiresAfter:0,expiresBefore:3660*86400+1},
 ]) await assert.rejects(()=>listApiKeys(db,"tenant-1",options));
 assert.equal(db.calls.length,0);
});

test("API key HTTP expiry filters accept numeric windows and reject malformed query values", async () => {
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {async all(){calls.push({sql,args});return {results:[]};}};}};}};
 const response=await handleApiKeyRequest(new Request("https://hub/v1/api-keys?expiresAfter=100&expiresBefore=500"),db,{tenantId:"tenant-1",scopes:["keys:read"]});
 assert.equal(response.status,200);
 assert.deepEqual(calls[0].args,["tenant-1","","",100,100,500,500,51]);
 const invalidDb=fakeDb();
 for(const query of ["expiresAfter=","expiresBefore=abc","expiresAfter=1&expiresAfter=2","expiresBefore=1.5"]){
  const invalid=await handleApiKeyRequest(new Request("https://hub/v1/api-keys?"+query),invalidDb,{tenantId:"tenant-1",scopes:["keys:read"]});
  assert.equal(invalid.status,400,query);
 }
 assert.equal(invalidDb.calls.length,0);
});
