import test from "node:test";
import assert from "node:assert/strict";
import { routeApiRequest } from "./api-router.js";

const token = "a2a_live_" + "A".repeat(43);
const scopes = ["agents:read","agents:write","messages:send","messages:read","messages:cancel","tasks:write","tasks:read","tasks:cancel","usage:read","keys:read","keys:write","sessions:read","sessions:write","agents:read","usage:read"];
function dbMock({ rateLimit = true, usageError = false, keyScopes = scopes, agent = { id:"agent-1", tenant_id:"tenant-1", external_id:"a1", display_name:"Agent One", protocol:"a2a", endpoint:null, status:"active", capabilities_json:"{}", created_at:1, updated_at:1 } } = {}) {
 const calls=[];
 return {calls,async batch(statements){calls.push({batch:true,statements:statements.map((statement)=>({sql:statement.sql,args:statement.args}))});return statements.map(()=>({meta:{changes:1}}));},prepare(sql){return {bind(...args){return {sql,args,
  async first(){
   calls.push({sql,args});
   if(usageError && sql.includes("SUM(u.units)")) throw new Error("simulated D1 read failure");
   if(sql.includes("api_rate_limits")) return rateLimit ? {count:1} : null; if(sql.includes("FROM api_keys k JOIN tenants")) return {key_id:"key-1",tenant_id:"tenant-1",scopes_json:JSON.stringify(keyScopes),expires_at:null,tenant_status:"active"}; if(sql.includes("FROM api_keys WHERE tenant_id=? AND id=? AND status='active' LIMIT 1")) return {scopes_json:JSON.stringify(["keys:admin","tasks:read","usage:read"])};
   if(sql.includes("FROM agents WHERE tenant_id=? AND id=?")) return agent;
   return null;
  },
  async all(){calls.push({sql,args});return {results:[]};},
  async run(){calls.push({sql,args});return {meta:{changes:1}};}
 };}};}};
}
function authorized(path, {method="GET",body,headers={}}={}) {
 return new Request("https://hub.example"+path,{method,headers:{authorization:"Bearer "+token,...(body===undefined?{}:{"content-type":"application/json","accept":"application/json, text/event-stream","MCP-Protocol-Version":"2025-06-18"}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
}

test("non-API paths are left to the edge proxy", async () => {
 assert.equal(await routeApiRequest(new Request("https://hub.example/ordinary"),{}),null);
});
test("API routes fail closed without a configured D1 binding", async () => {
 const response=await routeApiRequest(new Request("https://hub.example/v1/agents"),{});
 assert.equal(response.status,503);
});
test("tenant API rejects missing bearer credentials", async () => {
 const response=await routeApiRequest(new Request("https://hub.example/v1/agents"),{A2A_HUB_DB:dbMock()});
 assert.equal(response.status,401);
});
test("Agent registry is routed after API-key authentication", async () => {
 const db=dbMock();
 const response=await routeApiRequest(authorized("/v1/agents"),{A2A_HUB_DB:db});
 assert.equal(response.status,200);
 assert.deepEqual((await response.json()).items,[]);
 assert.ok(db.calls.some(x=>x.sql.includes("FROM api_keys")));
 assert.ok(db.calls.some(x=>x.sql.includes("FROM agents WHERE tenant_id=? AND (?='' OR status=?) AND (?='' OR protocol=?) AND id>?")));
});
test("MCP tools/list is served by the same authenticated tenant gateway", async () => {
 const db=dbMock();
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:1,method:"tools/list"}}),{A2A_HUB_DB:db});
 assert.equal(response.status,200);
 const body=await response.json();
 assert.ok(body.result.tools.some(x=>x.name==="tasks.submit"));
});
test("session routing derives tenant identity from API key and validates active Agent", async () => {
 const db=dbMock();
 let captured;
 const env={A2A_HUB_DB:db,AGENT_SESSIONS:{
  idFromName(name){assert.equal(name,"session:tenant-1:sess-1");return "do-id";},
  get(id){assert.equal(id,"do-id");return {async fetch(request){captured=request;return new Response(JSON.stringify({ok:true}),{status:201});}};}
 }};
 const response=await routeApiRequest(authorized("/v1/sessions/sess-1",{method:"POST",body:{agentId:"agent-1"}}),env);
 assert.equal(response.status,201);
 assert.equal(captured.headers.get("x-a2a-tenant-id"),"tenant-1");
 assert.equal(captured.headers.get("x-a2a-agent-id"),"agent-1");
 assert.equal(new URL(captured.url).pathname,"/sessions/sess-1");
});
test("session routing rejects inactive or foreign Agents before Durable Object access", async () => {
 const db=dbMock({agent:null});
 let accessed=false;
 const env={A2A_HUB_DB:db,AGENT_SESSIONS:{idFromName(){accessed=true;return "do";},get(){accessed=true;return {fetch(){}};}}};
 const response=await routeApiRequest(authorized("/v1/sessions/sess-1",{method:"POST",body:{agentId:"agent-1"}}),env);
 assert.equal(response.status,403);
 assert.equal(accessed,false);
});

test("API key management route is wired through the authenticated Worker gateway", async () => {
 const db=dbMock();
 const response=await routeApiRequest(authorized("/v1/api-keys"),{A2A_HUB_DB:db});
 assert.equal(response.status,200);
 assert.deepEqual((await response.json()).items,[]);
 assert.ok(db.calls.some(x=>x.sql.includes("FROM api_keys")));
});

test("tenant-wide rate limit rejects authenticated API requests at the configured ceiling", async () => {
 const db=dbMock({rateLimit:false});
 const response=await routeApiRequest(authorized("/v1/agents"),{A2A_HUB_DB:db,API_RATE_LIMIT_PER_MINUTE:"1"});
 assert.equal(response.status,429);
 assert.equal(response.headers.get("retry-after")!==null,true);
 assert.equal((await response.json()).error,"rate_limit_exceeded");
});

test("successful tenant API responses expose remaining rate-limit budget", async () => {
 const db=dbMock();
 const response=await routeApiRequest(authorized("/v1/agents"),{A2A_HUB_DB:db,API_RATE_LIMIT_PER_MINUTE:"120"});
 assert.equal(response.status,200);
 assert.equal(response.headers.get("x-ratelimit-limit"),"120");
 assert.equal(response.headers.get("x-ratelimit-remaining"),"119");
 assert.equal(response.headers.get("x-ratelimit-reset")!==null,true);
 assert.equal(response.headers.get("retry-after"),null);
});
test("routed API errors retain rate-limit headers", async () => {
 const db=dbMock();
 const response=await routeApiRequest(authorized("/v1/not-a-route"),{A2A_HUB_DB:db,API_RATE_LIMIT_PER_MINUTE:"120"});
 assert.equal(response.status,404);
 assert.equal(response.headers.get("x-ratelimit-limit"),"120");
 assert.equal(response.headers.get("x-ratelimit-remaining"),"119");
});


test("unexpected downstream failures become 503 responses with rate-limit headers", async () => {
 const db=dbMock({usageError:true});
 const response=await routeApiRequest(authorized("/v1/usage"),{A2A_HUB_DB:db,API_RATE_LIMIT_PER_MINUTE:"120"});
 assert.equal(response.status,503);
 assert.equal((await response.json()).error,"api_service_unavailable");
 assert.equal(response.headers.get("x-ratelimit-limit"),"120");
 assert.equal(response.headers.get("x-ratelimit-remaining"),"119");
 assert.equal(response.headers.get("x-ratelimit-reset")!==null,true);
});


test("session creation requires sessions:write even for an active tenant Agent", async () => {
 const db=dbMock({keyScopes:["agents:read","sessions:read"]});
 let accessed=false;
 const env={A2A_HUB_DB:db,AGENT_SESSIONS:{
  idFromName(){accessed=true;return "do-id";},
  get(){accessed=true;return {fetch(){throw new Error("must not reach Durable Object");}};}
 }};
 const response=await routeApiRequest(authorized("/v1/sessions/sess-1",{method:"POST",body:{agentId:"agent-1"}}),env);
 assert.equal(response.status,403);
 assert.equal((await response.json()).error,"insufficient_scope");
 assert.equal(accessed,false);
});

test("Agent usage summary is routed through the authenticated tenant gateway",async()=>{
 const db=dbMock();
 const response=await routeApiRequest(authorized("/v1/agents/agent-1/usage"),{A2A_HUB_DB:db});
 assert.equal(response.status,404);
 assert.equal((await response.json()).error,"agent_not_found");
 assert.ok(db.calls.some(x=>x.sql?.includes("FROM agents a LEFT JOIN usage_events")));
});

test("Agent usage event history is routed through the authenticated tenant gateway",async()=>{
 const db=dbMock();
 const response=await routeApiRequest(authorized("/v1/agents/agent-1/usage/events"),{A2A_HUB_DB:db});
 assert.equal(response.status,200);
 assert.ok(db.calls.some(x=>x.sql?.includes("FROM usage_events WHERE tenant_id=? AND agent_id=?")));
});


test("subscription event history is routed through the authenticated billing gateway", async () => {
 const db=dbMock({keyScopes:[...scopes,"billing:read"]});
 const response=await routeApiRequest(authorized("/v1/billing/subscription-events"),{A2A_HUB_DB:db});
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{items:[],nextCursor:null});
 assert.ok(db.calls.some(x=>x.sql?.includes("FROM subscription_events WHERE tenant_id=?")));
});


test("subscription inventory endpoint is routed through the authenticated billing gateway", async () => {
 const db=dbMock({keyScopes:[...scopes,"billing:read"]});
 const response=await routeApiRequest(authorized("/v1/billing/subscriptions"),{A2A_HUB_DB:db});
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{items:[],nextCursor:null});
 assert.ok(db.calls.some(x=>x.sql?.includes("FROM subscriptions s JOIN plan_catalog p") && x.sql?.includes("s.tenant_id=?")));
});

 
test("MCP API-key create and revocation use tenant-bound writes and audit actor", async () => {
 const db=dbMock();
 const created=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:220,method:"tools/call",params:{name:"api_keys.create",arguments:{label:"automation",scopes:["usage:read"]}}}}),{A2A_HUB_DB:db});
 assert.equal(created.status,200);
 const createdKey=(await created.json()).result.structuredContent;
 assert.ok(createdKey.key.startsWith("a2a_live_"));
 assert.ok(db.calls.some(x=>x.batch && x.statements[0].sql.includes("INSERT INTO api_keys") && x.statements[0].args[7]==="tenant-1"));
 const escalated=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:221,method:"tools/call",params:{name:"api_keys.create",arguments:{label:"admin",scopes:["*"]}}}}),{A2A_HUB_DB:db});
 assert.equal((await escalated.json()).result.isError,true);
 const revoked=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:222,method:"tools/call",params:{name:"api_keys.revoke",arguments:{keyId:"key-9",reasonCode:"compromised"}}}}),{A2A_HUB_DB:db});
 assert.equal((await revoked.json()).result.structuredContent.status,"revoked");
 assert.ok(db.calls.some(x=>x.batch && x.statements[0].sql.includes("UPDATE api_keys SET status='revoked'") && x.statements[0].args[0]==="tenant-1"));
});


test("MCP API-key rotation requires keys:admin for grace periods before any D1 write", async () => {
 const db=dbMock({keyScopes:["keys:write"]});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:344,method:"tools/call",params:{name:"api_keys.rotate",arguments:{keyId:"key-1",gracePeriodSeconds:300}}}}),{A2A_HUB_DB:db});
 assert.equal(response.status,200);
 assert.equal((await response.json()).result.isError,true);
 assert.equal(db.calls.some(x=>x.batch),false);
});
test("MCP API-key rotation prevents delegated scope escalation before D1 write", async () => {
 const db=dbMock({keyScopes:["keys:write","usage:read"]});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:345,method:"tools/call",params:{name:"api_keys.rotate",arguments:{keyId:"key-1",scopes:["keys:admin"]}}}}),{A2A_HUB_DB:db});
 assert.equal(response.status,200);
 assert.equal((await response.json()).result.isError,true);
 assert.equal(db.calls.some(x=>x.batch),false);
});


test("MCP API-key rotation without scopes cannot inherit privileges beyond the caller", async () => {
 const db=dbMock({keyScopes:["keys:write","usage:read"]});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{
   jsonrpc:"2.0",id:346,method:"tools/call",params:{name:"api_keys.rotate",arguments:{keyId:"key-target"}},
 }}),{A2A_HUB_DB:db});
 assert.equal(response.status,200);
 assert.equal((await response.json()).result.isError,false);
 assert.ok(db.calls.some(x=>x.sql?.includes("SELECT scopes_json FROM api_keys WHERE tenant_id=? AND id=? AND status='active' LIMIT 1") &&
   x.args[0]==="tenant-1" && x.args[1]==="key-target"));
 const insert=db.calls.find(x=>x.batch)?.statements?.[0];
 assert.ok(insert);
 assert.equal(insert.args[3],JSON.stringify(["usage:read"]));
});

test("MCP API-key rotation with omitted scopes fails closed for missing target before any write", async () => {
 const base=dbMock({keyScopes:["keys:write","usage:read"]});
 const db={...base,prepare(sql){const stmt=base.prepare(sql);return {bind(...args){const bound=stmt.bind(...args);if(sql.includes("SELECT scopes_json FROM api_keys WHERE tenant_id=?"))return {...bound,async first(){base.calls.push({sql,args});return null;}};return bound;}};}};
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{
   jsonrpc:"2.0",id:347,method:"tools/call",params:{name:"api_keys.rotate",arguments:{keyId:"missing-key"}},
 }}),{A2A_HUB_DB:db});
 assert.equal(response.status,200);
 assert.equal((await response.json()).result.isError,true);
 assert.equal(base.calls.some(x=>x.batch),false);
});
