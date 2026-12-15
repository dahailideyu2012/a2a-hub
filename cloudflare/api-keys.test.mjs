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


test("API key inventory supports status and bounded creation-time filters on cursor and page SQL", async () => {
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {
  async first(){calls.push({kind:"first",sql,args});return {id:"cursor-1",created_at:100};},
  async all(){calls.push({kind:"all",sql,args});return {results:[{id:"k2",label:"two",key_prefix:"p",scopes_json:"[]",status:"revoked",created_at:90}]};},
 };}};}};
 const result=await listApiKeys(db,"tenant-1",{status:"revoked",createdSince:50,createdUntil:150,after:"cursor-1",limit:5});
 assert.equal(result.items[0].id,"k2");
 assert.equal(calls.length,2);
 assert.deepEqual(calls[0].args,["tenant-1","cursor-1","revoked",50,150]);
 assert.deepEqual(calls[1].args,["tenant-1","revoked",50,150,100,100,"cursor-1",6]);
 for(const call of calls){
  assert.match(call.sql,/tenant_id=\?/);
  assert.match(call.sql,/status=\?/);
  assert.match(call.sql,/created_at>=\?/);
  assert.match(call.sql,/created_at<\?/);
 }
 assert.doesNotMatch(calls[1].sql,/key_hash/);
});

test("API key inventory rejects a cursor outside the active filter before page query", async () => {
 let pages=0;
 const db={prepare(){return {bind(){return {
  async first(){return null;},async all(){pages++;return {results:[]};},
 };}};}};
 await assert.rejects(()=>listApiKeys(db,"tenant-1",{status:"active",after:"revoked-key"}),/cursor is invalid/);
 assert.equal(pages,0);
});

test("API key inventory validates status and 366-day creation window", async () => {
 await assert.rejects(()=>listApiKeys(fakeDb(),"tenant-1",{status:"pending"}),/status/);
 await assert.rejects(()=>listApiKeys(fakeDb(),"tenant-1",{createdSince:200,createdUntil:100}),/positive/);
 await assert.rejects(()=>listApiKeys(fakeDb(),"tenant-1",{createdSince:0,createdUntil:366*86400+1}),/366 days/);
});

test("API key inventory HTTP rejects duplicate, empty, unknown and malformed filters before DB", async () => {
 for(const query of ["status=active&status=revoked","status=","unknown=1","createdSince=nope","createdUntil=1.5","createdSince=200&createdUntil=100"]){
  const db=fakeDb();
  const response=await handleApiKeyRequest(new Request("https://hub/v1/api-keys?"+query),db,{tenantId:"tenant-1",scopes:["keys:read"]});
  assert.equal(response.status,400,query);
  assert.equal(db.calls.length,0,query);
 }
});

test("API key inventory HTTP returns filtered results for valid query", async () => {
 const db={prepare(sql){return {bind(...args){return {async all(){return {results:[{id:"k1",label:"active",key_prefix:"p",scopes_json:"[]",status:"active",created_at:120}]};}};}};}};
 const response=await handleApiKeyRequest(new Request("https://hub/v1/api-keys?status=active&createdSince=100&createdUntil=200&limit=10"),db,{tenantId:"tenant-1",scopes:["keys:read"]});
 assert.equal(response.status,200);
 const body=await response.json();
 assert.equal(body.items[0].status,"active");
});


test("API key expiry filters are tenant and cursor fenced in both queries", async () => {
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {
  async first(){calls.push({kind:"first",sql,args});return {id:"k0",created_at:100};},
  async all(){calls.push({kind:"all",sql,args});return {results:[{id:"k1",label:"expiring",key_prefix:"p",scopes_json:"[]",status:"active",created_at:120,expires_at:180}]};},
 };}};}};
 const result=await listApiKeys(db,"tenant-1",{expiresSince:150,expiresUntil:200,after:"k0"});
 assert.equal(result.items.length,1);assert.equal(calls.length,2);
 const cursorCall=calls.find(call=>call.kind==="first");
 const pageCall=calls.find(call=>call.kind==="all");
 assert.match(cursorCall.sql,/tenant_id=\?/);assert.match(cursorCall.sql,/expires_at>=\?/);assert.match(cursorCall.sql,/expires_at<\?/);
 assert.deepEqual(cursorCall.args.slice(0,4),["tenant-1","k0",150,200]);
 assert.match(pageCall.sql,/tenant_id=\?/);assert.match(pageCall.sql,/expires_at>=\?/);assert.match(pageCall.sql,/expires_at<\?/);
 assert.deepEqual(pageCall.args.slice(0,3),["tenant-1",150,200]);
});

test("API key expiry filters validate ranges and reject malformed HTTP parameters before DB", async () => {
 await assert.rejects(()=>listApiKeys(fakeDb(),"tenant-1",{expiresSince:200,expiresUntil:100}),/positive/);
 await assert.rejects(()=>listApiKeys(fakeDb(),"tenant-1",{expiresSince:0,expiresUntil:366*86400+1}),/366 days/);
 for(const query of ["expiresSince=nope","expiresUntil=1.5","expiresSince=200&expiresUntil=100","expiresSince="]){
  const db=fakeDb();const response=await handleApiKeyRequest(new Request("https://hub/v1/api-keys?"+query),db,{tenantId:"tenant-1",scopes:["keys:read"]});
  assert.equal(response.status,400,query);assert.equal(db.calls.length,0,query);
 }
});


test("API key last-used time filters are tenant-scoped and bound to cursor and page SQL", async () => {
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {
  async first(){calls.push({kind:"first",sql,args});return {id:"key-cursor",created_at:200};},
  async all(){calls.push({kind:"all",sql,args});return {results:[{id:"key-next",label:"automation",key_prefix:"a2a_live_123",scopes_json:"[]",status:"active",created_at:150,expires_at:null,last_used_at:150}]};},
 };}};}};
 const out=await listApiKeys(db,"tenant-1",{after:"key-cursor",lastUsedSince:100,lastUsedUntil:300});
 assert.equal(out.items[0].id,"key-next");
 assert.equal(calls.length,2);
 const cursorCall=calls.find(call=>call.kind==="first");
 const pageCall=calls.find(call=>call.kind==="all");
 for(const call of calls){
  assert.match(call.sql,/tenant_id=\\?/);
  assert.match(call.sql,/last_used_at>=\\?/);
  assert.match(call.sql,/last_used_at<\\?/);
 }
 assert.deepEqual(cursorCall.args,["tenant-1","key-cursor",100,300]);
 assert.deepEqual(pageCall.args.slice(0,3),["tenant-1",100,300]);
 assert.deepEqual(pageCall.args.slice(3,6),[200,200,"key-cursor"]);
});

test("API key last-used filters are accepted by HTTP and reject malformed ranges before DB", async () => {
 const identity={tenantId:"tenant-1",scopes:["keys:read"]};
 const db={calls:[],prepare(sql){return {bind(...args){return {async all(){db.calls.push({sql,args});return {results:[]};}};}};}};
 const ok=await handleApiKeyRequest(new Request("https://hub/v1/api-keys?lastUsedSince=100&lastUsedUntil=200"),db,identity);
 assert.equal(ok.status,200);
 assert.ok(db.calls[0].sql.includes("last_used_at>=?"));
 assert.ok(db.calls[0].sql.includes("last_used_at<?"));
 for(const query of ["lastUsedSince=nope","lastUsedUntil=-1","lastUsedSince=200&lastUsedUntil=100","lastUsedSince=1&lastUsedSince=2","lastUsedSince="]){
  const invalidDb={calls:[],prepare(sql){return {bind(...args){return {async all(){invalidDb.calls.push({sql,args});return {results:[]};}};}};}};
  const response=await handleApiKeyRequest(new Request("https://hub/v1/api-keys?"+query),invalidDb,identity);
  assert.equal(response.status,400,query);
  assert.equal(invalidDb.calls.length,0,query);
 }
});


test("API-key exact scope filter is tenant-scoped and fenced into cursor and page queries", async () => {
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {
  async first(){calls.push({kind:"first",sql,args});return {id:"key-cursor",created_at:200};},
  async all(){calls.push({kind:"all",sql,args});return {results:[{id:"key-next",label:"worker",key_prefix:"a2a_live_123",scopes_json:"[]",status:"active",created_at:150}]};},
 };}};}};
 const out=await listApiKeys(db,"tenant-1",{after:"key-cursor",scope:"tasks:read"});
 assert.equal(out.items.length,1);assert.equal(calls.length,2);
 for(const call of calls){assert.match(call.sql,/tenant_id=\?/);assert.match(call.sql,/json_each\(api_keys\.scopes_json\)/);assert.ok(call.args.includes("tasks:read"));}
 assert.deepEqual(calls[0].args,["tenant-1","key-cursor","tasks:read"]);
 assert.deepEqual(calls[1].args.slice(0,2),["tenant-1","tasks:read"]);
});

test("API-key scope filter validates before DB and is exposed through HTTP", async () => {
 const identity={tenantId:"tenant-1",scopes:["keys:read"]};
 const calls=[];
 const db={calls,prepare(sql){return {bind(...args){return {async all(){calls.push({sql,args});return {results:[]};}};}};}};
 const ok=await handleApiKeyRequest(new Request("https://hub/v1/api-keys?scope=tasks:read"),db,identity);
 assert.equal(ok.status,200);assert.match(calls[0].sql,/json_each/);assert.ok(calls[0].args.includes("tasks:read"));
 for(const query of ["scope=","scope=BAD","scope=tasks:read&scope=keys:read","unknown=1"]){
  const invalid={calls:[],prepare(sql){return {bind(...args){return {async all(){invalid.calls.push({sql,args});return {results:[]};}};}};}};
  const response=await handleApiKeyRequest(new Request("https://hub/v1/api-keys?"+query),invalid,identity);
  assert.equal(response.status,400,query);assert.equal(invalid.calls.length,0,query);
 }
});


test("API-key label filter is tenant-scoped and fenced into cursor and page queries", async () => {
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {
  async first(){calls.push({kind:"first",sql,args});return {id:"key-cursor",created_at:200};},
  async all(){calls.push({kind:"all",sql,args});return {results:[{id:"key-next",label:"worker-prod",key_prefix:"a2a_live_123",scopes_json:"[]",status:"active",created_at:150}]};},
 };}};}};
 const out=await listApiKeys(db,"tenant-1",{after:"key-cursor",label:"worker-prod"});
 assert.equal(out.items.length,1);assert.equal(calls.length,2);
 for(const call of calls){assert.match(call.sql,/tenant_id=\?/);assert.match(call.sql,/label=\?/);}
 assert.deepEqual(calls[0].args,["tenant-1","key-cursor","worker-prod"]);
 assert.deepEqual(calls[1].args.slice(0,2),["tenant-1","worker-prod"]);
 assert.deepEqual(calls[1].args.slice(2,5),[200,200,"key-cursor"]);
});

test("API-key label filter accepts exact label and rejects malformed values before DB", async () => {
 const identity={tenantId:"tenant-1",scopes:["keys:read"]};const db={calls:[],prepare(sql){return {bind(...args){return {async all(){db.calls.push({sql,args});return {results:[]};}};}};}};
 const ok=await handleApiKeyRequest(new Request("https://hub/v1/api-keys?label=worker-prod"),db,identity);
 assert.equal(ok.status,200);assert.ok(db.calls[0].sql.includes("label=?"));
 for(const query of ["label=","label=worker&label=other","unknown=1"]){
  const invalid={calls:[],prepare(sql){return {bind(...args){return {async all(){invalid.calls.push({sql,args});return {results:[]};}};}};}};
  const response=await handleApiKeyRequest(new Request("https://hub/v1/api-keys?"+query),invalid,identity);
  assert.equal(response.status,400,query);assert.equal(invalid.calls.length,0,query);
 }
});


test("API-key exact prefix filter is tenant-scoped and fenced into cursor and page queries", async () => {
 const prefix="a2a_live_1234567";
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {
  async first(){calls.push({kind:"first",sql,args});return {id:"key-cursor",created_at:200};},
  async all(){calls.push({kind:"all",sql,args});return {results:[{id:"key-next",label:"worker",key_prefix:prefix,scopes_json:"[]",status:"active",created_at:150,expires_at:null,last_used_at:null}]};},
 };}};}};
 const out=await listApiKeys(db,"tenant-1",{after:"key-cursor",prefix});
 assert.equal(out.items[0].prefix,prefix);assert.equal(calls.length,2);
 const cursor=calls.find(call=>call.kind==="first"),page=calls.find(call=>call.kind==="all");
 for(const call of calls){assert.ok(call.sql.includes("tenant_id=?"));assert.ok(call.sql.includes("key_prefix=?"));}
 assert.deepEqual(cursor.args,["tenant-1","key-cursor",prefix]);
 assert.deepEqual(page.args.slice(0,2),["tenant-1",prefix]);
});

test("API-key prefix filter is exposed by HTTP and rejects invalid values before DB", async () => {
 const identity={tenantId:"tenant-1",scopes:["keys:read"]};
 const db={calls:[],prepare(sql){return {bind(...args){return {async all(){db.calls.push({sql,args});return {results:[]};}};}};}};
 const prefix="a2a_live_1234567";
 const ok=await handleApiKeyRequest(new Request("https://hub/v1/api-keys?prefix="+prefix),db,identity);
 assert.equal(ok.status,200);assert.ok(db.calls[0].sql.includes("key_prefix=?"));assert.ok(db.calls[0].args.includes(prefix));
 for(const query of ["prefix=","prefix=bad","prefix=a2a_live_12345678","prefix=a2a_live_1234567&prefix=a2a_live_7654321","unknown=1"]){
  const invalid={calls:[],prepare(sql){return {bind(...args){return {async all(){invalid.calls.push({sql,args});return {results:[]};}};}};}};
  const response=await handleApiKeyRequest(new Request("https://hub/v1/api-keys?"+query),invalid,identity);
  assert.equal(response.status,400,query);assert.equal(invalid.calls.length,0,query);
 }
});
