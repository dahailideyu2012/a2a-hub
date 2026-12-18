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
   if(sql.includes("api_rate_limits")) return rateLimit ? {count:1} : null; if(sql.includes("FROM api_keys k JOIN tenants")) return {key_id:"key-1",tenant_id:"tenant-1",scopes_json:JSON.stringify(keyScopes),expires_at:null,tenant_status:"active"};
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


test("API-key usage event history enforces keys:read at the Worker service boundary", async () => {
 const db=dbMock({keyScopes:["usage:read"]});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:331,method:"tools/call",params:{name:"api_keys.usage_events.list",arguments:{apiKeyId:"key-1"}}}}),{A2A_HUB_DB:db});
 assert.equal(response.status,200);
 assert.equal((await response.json()).result.isError,true);
 assert.equal(db.calls.some(x=>x.sql?.includes("SELECT id FROM api_keys WHERE tenant_id=? AND id=? LIMIT 1")),false);
});


test("API-key usage event detail REST route is tenant/key/event bound", async () => {
 const db=dbMock();
 const response=await routeApiRequest(authorized("/v1/api-keys/key-1/usage/events/evt-1"),{A2A_HUB_DB:db});
 assert.equal(response.status,404);
 assert.equal((await response.json()).error,"usage_event_not_found");
 const lookup=db.calls.find(x=>x.sql?.includes("FROM api_keys k INNER JOIN usage_events u") && x.sql?.includes("u.id=?"));
 assert.ok(lookup);
 assert.deepEqual(lookup.args,["tenant-1","key-1","evt-1"]);
});

test("MCP API-key usage event detail enforces keys:read at the Worker service boundary", async () => {
 const deniedDb=dbMock({keyScopes:["usage:read"]});
 const denied=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:332,method:"tools/call",params:{name:"api_keys.usage_events.get",arguments:{apiKeyId:"key-1",eventId:"evt-1"}}}}),{A2A_HUB_DB:deniedDb});
 assert.equal((await denied.json()).result.isError,true);
 assert.equal(deniedDb.calls.some(x=>x.sql?.includes("FROM api_keys k INNER JOIN usage_events u") && x.sql?.includes("u.id=?")),false);

 const db=dbMock({keyScopes:["usage:read","keys:read"]});
 const allowed=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:333,method:"tools/call",params:{name:"api_keys.usage_events.get",arguments:{apiKeyId:"key-1",eventId:"evt-1"}}}}),{A2A_HUB_DB:db});
 assert.equal(allowed.status,200);
 assert.ok(db.calls.some(x=>x.sql?.includes("FROM api_keys k INNER JOIN usage_events u") && x.args?.[0]==="tenant-1"));
});


test("MCP agents.usage_events.get binds tenant, Agent and event at the Worker boundary", async () => {
 const db=dbMock({keyScopes:[...scopes,"usage:read"]});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:480,method:"tools/call",params:{name:"agents.usage_events.get",arguments:{agentId:"agent-1",eventId:"usage-1"}}}}),{A2A_HUB_DB:db});
 assert.equal(response.status,200);
 const lookup=db.calls.find(x=>x.sql?.includes("FROM agents a INNER JOIN usage_events u") && x.sql?.includes("u.id=?"));
 assert.ok(lookup);
 assert.deepEqual(lookup.args,["tenant-1","agent-1","usage-1"]);
});

test("MCP agents.usage_events.get rechecks agents:read before database access", async () => {
 const db=dbMock({keyScopes:["usage:read"]});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:481,method:"tools/call",params:{name:"agents.usage_events.get",arguments:{agentId:"agent-1",eventId:"usage-1"}}}}),{A2A_HUB_DB:db});
 assert.equal((await response.json()).result.isError,true);
 assert.equal(db.calls.some(x=>x.sql?.includes("FROM agents a INNER JOIN usage_events u")),false);
});


test("Agent usage event detail REST route binds authenticated tenant, Agent and event", async () => {
 const db=dbMock();
 const response=await routeApiRequest(authorized("/v1/agents/agent-1/usage/events/evt-1"),{A2A_HUB_DB:db});
 assert.equal(response.status,404);
 assert.equal((await response.json()).error,"usage_event_not_found");
 const lookup=db.calls.find(x=>x.sql?.includes("FROM agents a INNER JOIN usage_events u") && x.sql?.includes("u.id=?"));
 assert.ok(lookup);
 assert.deepEqual(lookup.args,["tenant-1","agent-1","evt-1"]);
});

test("Agent usage event detail REST route requires both scopes before event lookup", async () => {
 const db=dbMock({keyScopes:["usage:read"]});
 const response=await routeApiRequest(authorized("/v1/agents/agent-1/usage/events/evt-1"),{A2A_HUB_DB:db});
 assert.equal(response.status,403);
 assert.equal(db.calls.some(x=>x.sql?.includes("FROM agents a INNER JOIN usage_events u") && x.sql?.includes("u.id=?")),false);
});

test("Agent usage event detail REST route rejects query overrides", async () => {
 const db=dbMock();
 const response=await routeApiRequest(authorized("/v1/agents/agent-1/usage/events/evt-1?tenantId=tenant-2"),{A2A_HUB_DB:db});
 assert.equal(response.status,400);
 assert.equal((await response.json()).error,"invalid_usage_parameter");
 assert.equal(db.calls.some(x=>x.sql?.includes("FROM agents a INNER JOIN usage_events u") && x.sql?.includes("u.id=?")),false);
});

test("Remote MCP exposes api_keys.list as a tenant-scoped read tool",async()=>{const db=dbMock();const r=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:940,method:"tools/list"}}),{A2A_HUB_DB:db});assert.ok((await r.json()).result.tools.some(x=>x.name==="api_keys.list"));});
test("MCP api_keys.list applies filters and safe projection using authenticated tenant",async()=>{const db=dbMock();const r=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:941,method:"tools/call",params:{name:"api_keys.list",arguments:{status:"active",scope:"usage:read",limit:20,createdSince:100,createdUntil:200}}}}),{A2A_HUB_DB:db});const body=await r.json();assert.equal(body.result.isError,false);const q=db.calls.find(x=>x.sql?.includes("FROM api_keys WHERE tenant_id=?")&&x.sql?.includes("json_each(api_keys.scopes_json)"));assert.ok(q);assert.deepEqual(q.args,["tenant-1","active","usage:read",100,200,21]);assert.doesNotMatch(q.sql,/key_hash|secret/i);});
test("MCP api_keys.list checks keys:read before API-key inventory query",async()=>{const db=dbMock({keyScopes:["usage:read"]});const r=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:942,method:"tools/call",params:{name:"api_keys.list",arguments:{}}}}),{A2A_HUB_DB:db});assert.equal((await r.json()).result.isError,true);assert.equal(db.calls.some(x=>x.sql?.includes("FROM api_keys WHERE tenant_id=?")),false);});
test("MCP api_keys.list rejects caller-supplied tenant identifiers",async()=>{const db=dbMock();const r=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:943,method:"tools/call",params:{name:"api_keys.list",arguments:{tenantId:"tenant-2"}}}}),{A2A_HUB_DB:db});assert.equal((await r.json()).error.code,-32602);assert.equal(db.calls.some(x=>x.sql?.includes("FROM api_keys WHERE tenant_id=?")),false);});


test("Remote MCP sessions.create routes through the tenant and active Agent boundary", async () => {
 const db=dbMock();
 let captured, objectName;
 const env={A2A_HUB_DB:db,AGENT_SESSIONS:{
  idFromName(name){objectName=name;return "session-do";},
  get(id){assert.equal(id,"session-do");return {async fetch(request){captured=request;return new Response(JSON.stringify({session:{sessionId:"sess-1",status:"online"}}),{status:201});}};}
 }};
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:1270,method:"tools/call",params:{name:"sessions.create",arguments:{sessionId:"sess-1",agentId:"agent-1"}}}}),env);
 const body=await response.json();
 assert.equal(body.result.isError,false);
 assert.equal(objectName,"session:tenant-1:sess-1");
 assert.equal(new URL(captured.url).pathname,"/sessions/sess-1");
 assert.equal(captured.method,"POST");
 assert.equal(captured.headers.get("x-a2a-tenant-id"),"tenant-1");
 assert.equal(captured.headers.get("x-a2a-agent-id"),"agent-1");
 assert.deepEqual(await captured.json(),{agentId:"agent-1"});
});

test("Remote MCP sessions.events.list uses the session read scope and bounded cursor", async () => {
 const db=dbMock({keyScopes:[...scopes,"sessions:read"]});
 let captured;
 const env={A2A_HUB_DB:db,AGENT_SESSIONS:{
  idFromName(){return "session-do";},
  get(){return {async fetch(request){captured=request;return new Response(JSON.stringify({events:[{sequence:5}],nextCursor:5,hasMore:false}));}};}
 }};
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:1271,method:"tools/call",params:{name:"sessions.events.list",arguments:{sessionId:"sess-1",agentId:"agent-1",after:4,limit:20}}}}),env);
 assert.equal((await response.json()).result.isError,false);
 assert.equal(captured.method,"GET");
 assert.equal(new URL(captured.url).pathname,"/sessions/sess-1/events");
 assert.equal(new URL(captured.url).searchParams.get("after"),"4");
 assert.equal(new URL(captured.url).searchParams.get("limit"),"20");
 assert.equal(captured.headers.get("x-a2a-tenant-id"),"tenant-1");
});

test("Remote MCP session heartbeat and close are routed as tenant-bound writes", async () => {
 const db=dbMock();
 const paths=[];
 const env={A2A_HUB_DB:db,AGENT_SESSIONS:{
  idFromName(){return "session-do";},
  get(){return {async fetch(request){paths.push({path:new URL(request.url).pathname,method:request.method,tenant:request.headers.get("x-a2a-tenant-id")});return new Response(JSON.stringify({status:"ok"}));}};}
 }};
 for (const [id,name] of [[1272,"sessions.heartbeat"],[1273,"sessions.close"]]) {
  const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id,method:"tools/call",params:{name,arguments:{sessionId:"sess-1",agentId:"agent-1"}}}}),env);
  assert.equal((await response.json()).result.isError,false);
 }
 assert.deepEqual(paths,[
  {path:"/sessions/sess-1/heartbeat",method:"POST",tenant:"tenant-1"},
  {path:"/sessions/sess-1/close",method:"POST",tenant:"tenant-1"},
 ]);
});

test("Remote MCP session tools reject missing scopes and inactive Agents before Durable Object access", async () => {
 const deniedDb=dbMock({keyScopes:["sessions:read"]});
 let accessed=false;
 const deniedEnv={A2A_HUB_DB:deniedDb,AGENT_SESSIONS:{idFromName(){accessed=true;return "do";},get(){accessed=true;return {fetch(){throw new Error("must not access");}};}}};
 const denied=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:1274,method:"tools/call",params:{name:"sessions.create",arguments:{sessionId:"sess-1",agentId:"agent-1"}}}}),deniedEnv);
 assert.equal((await denied.json()).result.isError,true);
 assert.equal(accessed,false);

 const inactiveDb=dbMock({agent:null});
 const inactiveEnv={A2A_HUB_DB:inactiveDb,AGENT_SESSIONS:{idFromName(){accessed=true;return "do";},get(){accessed=true;return {fetch(){throw new Error("must not access");}};}}};
 const inactive=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:1275,method:"tools/call",params:{name:"sessions.create",arguments:{sessionId:"sess-2",agentId:"agent-1"}}}}),inactiveEnv);
 assert.equal((await inactive.json()).result.isError,true);
 assert.equal(accessed,false);
});
