import test from "node:test";
import assert from "node:assert/strict";
import { hashApiKey, issueApiKey, rotateApiKey, authorizeApiKey, bearerToken, authenticateRequest, listApiKeys, revokeApiKey, revokeApiKeys, handleApiKeyRequest } from "./api-keys.js";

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
 assert.deepEqual(calls[0].args,["tenant-1",51]);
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
 assert.deepEqual(calls[0].args,["tenant-1","cursor-0"]);
 assert.match(calls[1].sql,/created_at<\? OR \(created_at=\? AND id<\?\)/);
 assert.match(calls[1].sql,/WHERE tenant_id=\?/);
 assert.deepEqual(calls[1].args,["tenant-1",40,40,"cursor-0",3]);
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
 assert.deepEqual(JSON.parse(db.calls[1].args[3]),{reasonCode:"unspecified"});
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

test("API key revocation records a bounded reason code in the audit event", async () => {
 const db=fakeDb();
 assert.equal(await revokeApiKey(db,"tenant-1","k1","actor-1",123,"compromised"),true);
 assert.deepEqual(JSON.parse(db.calls[1].args[3]),{reasonCode:"compromised"});
 await assert.rejects(()=>revokeApiKey(fakeDb(),"tenant-1","k1","actor-1",123,"free text"),/reasonCode/);
});

test("API key DELETE accepts only an allowlisted reason code and validates before DB", async () => {
 const db=fakeDb();
 const response=await handleApiKeyRequest(new Request("https://hub/v1/api-keys/k1",{
  method:"DELETE",headers:{"content-type":"application/json"},body:JSON.stringify({reasonCode:"owner_request"}),
 }),db,{tenantId:"tenant-1",keyId:"actor-1",scopes:["keys:write"]});
 assert.equal(response.status,200);
 assert.equal((await response.json()).reasonCode,"owner_request");
 assert.deepEqual(JSON.parse(db.calls[1].args[3]),{reasonCode:"owner_request"});
 for (const body of [JSON.stringify({reasonCode:"arbitrary"}),JSON.stringify({unknown:"x"}),"{"]) {
  const invalidDb=fakeDb();
  const invalid=await handleApiKeyRequest(new Request("https://hub/v1/api-keys/k1",{
   method:"DELETE",headers:{"content-type":"application/json"},body,
  }),invalidDb,{tenantId:"tenant-1",scopes:["keys:write"]});
  assert.equal(invalid.status,400);
  assert.equal(invalidDb.calls.length,0);
 }
});


test("API key inventory filters are tenant-bound and cursor-bound to status and exact scope", async () => {
 const calls=[];
 const rows=[{id:"k-next",label:"Read",key_prefix:"p",scopes_json:'["tasks:read"]',status:"active",created_at:20}];
 const db={prepare(sql){return {bind(...args){return {
  async first(){calls.push({sql,args});return {id:"k-cursor",created_at:30};},
  async all(){calls.push({sql,args});return {results:rows};},
 };}};}};
 const result=await listApiKeys(db,"tenant-1",{status:"active",scope:"tasks:read",after:"k-cursor",limit:5});
 assert.equal(result.items[0].id,"k-next");
 assert.match(calls[0].sql,/tenant_id=\? AND status=\? AND EXISTS \(SELECT 1 FROM json_each\(api_keys\.scopes_json\) WHERE value=\?\) AND id=\?/);
 assert.deepEqual(calls[0].args,["tenant-1","active","tasks:read","k-cursor"]);
 assert.match(calls[1].sql,/tenant_id=\? AND status=\? AND EXISTS/);
 assert.deepEqual(calls[1].args,["tenant-1","active","tasks:read",30,30,"k-cursor",6]);
});

test("API key inventory rejects invalid status, scope and malformed query before DB access", async () => {
 for (const query of ["?status=unknown","?scope=Bad%20Scope","?scope=","?status=active&status=revoked","?unknown=1"]) {
  const db=fakeDb();
  const response=await handleApiKeyRequest(new Request("https://hub/v1/api-keys"+query),db,{tenantId:"tenant-1",scopes:["keys:read"]});
  assert.equal(response.status,400,query);
  assert.equal(db.calls.length,0,query);
 }
});


test("API key creation window is applied to cursor and page SQL", async () => {
 const calls=[];
 const rows=[{id:"k-next",label:"Read",key_prefix:"p",scopes_json:"[]",status:"active",created_at:20}];
 const db={prepare(sql){return {bind(...args){return {
  async first(){calls.push({sql,args});return {id:"k-cursor",created_at:30};},
  async all(){calls.push({sql,args});return {results:rows};},
 };}};}};
 const result=await listApiKeys(db,"tenant-1",{createdSince:10,createdUntil:50,after:"k-cursor",limit:4});
 assert.equal(result.items[0].id,"k-next");
 assert.match(calls[0].sql,/tenant_id=\? AND created_at>=\? AND created_at<\? AND id=\?/);
 assert.deepEqual(calls[0].args,["tenant-1",10,50,"k-cursor"]);
 assert.match(calls[1].sql,/tenant_id=\? AND created_at>=\? AND created_at<\?/);
 assert.deepEqual(calls[1].args,["tenant-1",10,50,30,30,"k-cursor",5]);
});

test("API key HTTP route rejects invalid creation windows before DB access", async () => {
 for (const query of ["?createdSince=nope","?createdUntil=9007199254740992","?createdSince=20&createdUntil=10","?createdSince="]) {
  const db=fakeDb();
  const response=await handleApiKeyRequest(new Request("https://hub/v1/api-keys"+query),db,{tenantId:"tenant-1",scopes:["keys:read"]});
  assert.equal(response.status,400,query);
  assert.equal(db.calls.length,0,query);
 }
});


test("API key HTTP route accepts a valid integer creation window", async () => {
 const calls=[];
 const db={calls,prepare(sql){return {bind(...args){return {
  async all(){calls.push({sql,args});return {results:[]};},
 };}};}};
 const response=await handleApiKeyRequest(
  new Request("https://hub/v1/api-keys?createdSince=1&createdUntil=3"),
  db,
  {tenantId:"tenant-1",scopes:["keys:read"]},
 );
 assert.equal(response.status,200);
 assert.equal(calls.length,1);
 assert.match(calls[0].sql,/created_at>=\? AND created_at<\?/);
 assert.deepEqual(calls[0].args,["tenant-1",1,3,51]);
});


test("bulk API-key revocation is tenant-bound and pairs each changed key with one audit write", async () => {
 const calls=[];
 const db={
  prepare(sql){return {sql,args:[],bind(...args){this.args=args;return this;}}},
  async batch(statements){
   calls.push(...statements.map((statement)=>({sql:statement.sql,args:statement.args})));
   return [{meta:{changes:1}},{meta:{changes:1}},{meta:{changes:0}},{meta:{changes:0}}];
  },
 };
 const result=await revokeApiKeys(db,"tenant-1",["key-1","key-2"],"actor-1",123,"compromised");
 assert.deepEqual(result,{revokedCount:1,notFoundCount:1});
 assert.equal(calls.length,4);
 assert.match(calls[0].sql,/UPDATE api_keys SET status='revoked' WHERE tenant_id=\? AND id=\? AND status='active'/);
 assert.deepEqual(calls[0].args,["tenant-1","key-1"]);
 assert.match(calls[1].sql,/api_key\.revoked/);
 assert.deepEqual(JSON.parse(calls[1].args[3]),{reasonCode:"compromised"});
 assert.deepEqual(calls[2].args,["tenant-1","key-2"]);
 assert.deepEqual(calls[3].args.slice(1,3),["actor-1","key-2"]);
});

test("bulk API-key revocation validates bounds, duplicates and reason codes before DB access", async () => {
 for (const ids of [[],Array.from({length:51},(_,i)=>"key-"+i),["same","same"],["../unsafe"]]) {
  const db=fakeDb();
  await assert.rejects(()=>revokeApiKeys(db,"tenant-1",ids,"actor-1",123),/keyIds/);
  assert.equal(db.calls.length,0);
 }
 const db=fakeDb();
 await assert.rejects(()=>revokeApiKeys(db,"tenant-1",["key-1"],"actor-1",123,"free_text"),/reasonCode/);
 assert.equal(db.calls.length,0);
});

test("bulk API-key HTTP revocation requires keys:admin and rejects malformed batches before DB", async () => {
 const deniedDb=fakeDb();
 const denied=await handleApiKeyRequest(new Request("https://hub/v1/api-keys/revoke-batch",{
  method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({keyIds:["key-1"]}),
 }),deniedDb,{tenantId:"tenant-1",scopes:["keys:write"]});
 assert.equal(denied.status,403);
 assert.equal(deniedDb.calls.length,0);
 for (const body of [
  {keyIds:[]},{keyIds:["x","x"]},{keyIds:Array.from({length:51},(_,i)=>"k"+i)},
  {keyIds:["k1"],reasonCode:"free_text"},{keyIds:["k1"],extra:true},
 ]) {
  const db=fakeDb();
  const response=await handleApiKeyRequest(new Request("https://hub/v1/api-keys/revoke-batch",{
   method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),
  }),db,{tenantId:"tenant-1",keyId:"actor-1",scopes:["keys:admin"]});
  assert.equal(response.status,400);
  assert.equal(db.calls.length,0);
 }
});

test("bulk API-key HTTP revocation returns counts without disclosing requested ids", async () => {
 const db=fakeDb();
 const response=await handleApiKeyRequest(new Request("https://hub/v1/api-keys/revoke-batch",{
  method:"POST",headers:{"content-type":"application/json"},
  body:JSON.stringify({keyIds:["key-1"],reasonCode:"owner_request"}),
 }),db,{tenantId:"tenant-1",keyId:"actor-1",scopes:["keys:admin"]});
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{revokedCount:1,notFoundCount:0,reasonCode:"owner_request"});
 assert.equal(db.calls.length,2);
 assert.doesNotMatch(JSON.stringify(db.calls),/rawKey|key_hash/);
});

test("API key scope catalog is scope-first and only exposes assignable scopes", async () => {
 const db=fakeDb();
 const denied=await handleApiKeyRequest(new Request("https://hub/v1/api-keys/scopes"),db,{tenantId:"tenant-1",scopes:["keys:read"]});
 assert.equal(denied.status,403);
 assert.equal(db.calls.length,0);
 const response=await handleApiKeyRequest(new Request("https://hub/v1/api-keys/scopes"),db,{tenantId:"tenant-1",scopes:["keys:write","agents:read"]});
 assert.equal(response.status,200);
 const body=await response.json();
 assert.deepEqual(body.items.map(x=>x.scope),["agents:read","keys:write"]);
 assert.equal(body.wildcardAssignable,false);
 assert.equal(db.calls.length,0);
 const admin=await handleApiKeyRequest(new Request("https://hub/v1/api-keys/scopes"),db,{tenantId:"tenant-1",scopes:["keys:write","keys:admin"]});
 assert.equal(admin.status,200);
 const adminBody=await admin.json();
 assert.ok(adminBody.items.length>=15);
 assert.equal(adminBody.wildcardAssignable,true);
});


test("API key rotation revokes the old key, creates a digest-only replacement and writes paired audit records atomically", async () => {
  const db = fakeDb({ id: "old-key", label: "Worker", scopes_json: '["tasks:read"]', expires_at: 900 });
  const rotated = await rotateApiKey(db, {
    tenantId: "tenant-1", keyId: "old-key", actorKeyId: "old-key",
  }, 100);
  assert.match(rotated.key, /^a2a_live_/);
  assert.equal(rotated.replacedKeyId, "old-key");
  assert.deepEqual(rotated.scopes, ["tasks:read"]);
  assert.equal(rotated.expiresAt, 900);
  assert.equal(db.calls.length, 5);
  const batch = db.calls.slice(1);
  assert.match(batch[0].sql, /UPDATE api_keys SET status='revoked'/);
  assert.deepEqual(batch[0].args, ["tenant-1", "old-key", 100]);
  assert.match(batch[1].sql, /INSERT INTO api_keys/);
  assert.match(batch[1].sql, /changes\(\)=1/);
  assert.equal(batch[1].args[0], rotated.id);
  assert.notEqual(batch[1].args[3], rotated.key);
  assert.match(batch[2].sql, /api_key\.rotated_from/);
  assert.match(batch[3].sql, /api_key\.rotated_to/);
  assert.equal(JSON.stringify(batch).includes(rotated.key), false);
});

test("API key rotation refuses a missing, revoked or expired key without writes", async () => {
  const db = fakeDb(null);
  const result = await rotateApiKey(db, { tenantId: "tenant-1", keyId: "missing" }, 100);
  assert.equal(result, null);
  assert.equal(db.calls.length, 1);
});

test("API key HTTP rotation is self-service unless keys:admin and cannot escalate scopes", async () => {
  const denied = fakeDb({ id: "other-key", label: "Other", scopes_json: '["tasks:read"]', expires_at: null });
  const crossKey = await handleApiKeyRequest(new Request("https://hub/v1/api-keys/other-key/rotate", {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}",
  }), denied, { tenantId: "tenant-1", keyId: "actor-key", scopes: ["keys:write", "tasks:read"] });
  assert.equal(crossKey.status, 403);
  assert.equal(denied.calls.length, 0);

  const escalation = fakeDb({ id: "actor-key", label: "Self", scopes_json: '["tasks:read"]', expires_at: null });
  const deniedScope = await handleApiKeyRequest(new Request("https://hub/v1/api-keys/actor-key/rotate", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scopes: ["tasks:write"] }),
  }), escalation, { tenantId: "tenant-1", keyId: "actor-key", scopes: ["keys:write", "tasks:read"] });
  assert.equal(deniedScope.status, 403);
  assert.equal(escalation.calls.length, 0);

  const admin = fakeDb({ id: "other-key", label: "Other", scopes_json: '["tasks:read"]', expires_at: null });
  const allowed = await handleApiKeyRequest(new Request("https://hub/v1/api-keys/other-key/rotate", {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}",
  }), admin, { tenantId: "tenant-1", keyId: "admin-key", scopes: ["keys:write", "keys:admin"] });
  assert.equal(allowed.status, 200);
  assert.equal((await allowed.json()).key.replacedKeyId, "other-key");
  assert.equal(admin.calls.length, 5);
});
