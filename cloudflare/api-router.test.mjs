import test from "node:test";
import assert from "node:assert/strict";
import { routeApiRequest } from "./api-router.js";

const token = "a2a_live_" + "A".repeat(43);
const scopes = ["agents:read","agents:write","messages:send","messages:read","messages:cancel","tasks:write","tasks:read","tasks:cancel","usage:read","keys:read","keys:write","sessions:read","sessions:write","agents:read","usage:read"];
function dbMock({ rateLimit = true, usageError = false, keyScopes = scopes, agent = { id:"agent-1", tenant_id:"tenant-1", external_id:"a1", display_name:"Agent One", protocol:"a2a", endpoint:null, status:"active", capabilities_json:"{}", created_at:1, updated_at:1 } } = {}) {
 const calls=[];
 return {calls,prepare(sql){return {bind(...args){return {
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
 assert.ok(db.calls.some(x=>x.sql.includes("FROM agents WHERE tenant_id=? AND (?='' OR status=?) AND (?='' OR protocol=?) AND (?='' OR created_at>=?) AND (?='' OR created_at<?) AND id>?")));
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

test("MCP agents.get is wired to tenant-scoped Agent lookup", async () => {
 const db=dbMock();
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:91,method:"tools/call",params:{name:"agents.get",arguments:{agentId:"agent-1"}}}}),{A2A_HUB_DB:db});
 assert.equal(response.status,200);
 const body=await response.json();
 assert.equal(body.result.structuredContent.id,"agent-1");
 assert.equal(body.result.structuredContent.tenantId,"tenant-1");
 assert.ok(db.calls.some(x=>x.sql.includes("FROM agents WHERE tenant_id=? AND id=?")));
});

 
test("MCP usage analytics route through tenant-scoped event and daily queries", async () => {
 const db=dbMock({keyScopes:[...scopes,"usage:read"]});
 const events=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:200,method:"tools/call",params:{name:"usage.events.list",arguments:{since:100,until:200,limit:10}}}}),{A2A_HUB_DB:db});
 assert.equal(events.status,200);
 assert.deepEqual((await events.json()).result.structuredContent.items,[]);
 assert.ok(db.calls.some(x=>x.sql?.includes("FROM usage_events WHERE tenant_id=?") && x.args[0]==="tenant-1"));
 const daily=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:201,method:"tools/call",params:{name:"usage.daily.series",arguments:{since:100,until:200}}}}),{A2A_HUB_DB:db});
 assert.equal(daily.status,200);
 assert.deepEqual((await daily.json()).result.structuredContent.days,[]);
 assert.ok(db.calls.some(x=>x.sql?.includes("strftime('%Y-%m-%d', occurred_at") && x.args[0]==="tenant-1"));
});


test("MCP billing.provider.events.get uses authenticated tenant and safe tenant-bound lookup", async () => {
  const db=dbMock({keyScopes:[...scopes,"billing:read"]});
  const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{
    jsonrpc:"2.0",id:330,method:"tools/call",
    params:{name:"billing.provider.events.get",arguments:{eventId:"evt-1"}},
  }}),{A2A_HUB_DB:db});
  assert.equal(response.status,200);
  const body=await response.json();
  assert.equal(body.result.isError,false);
  assert.equal(body.result.structuredContent,null);
  assert.ok(db.calls.some(x=>x.sql?.includes("FROM billing_provider_events WHERE tenant_id=? AND id=? LIMIT 1") &&
    x.args[0]==="tenant-1" && x.args[1]==="evt-1"));
});

test("MCP billing.provider.events.get rejects insufficient scope before database lookup", async () => {
  const db=dbMock({keyScopes:[...scopes]});
  const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{
    jsonrpc:"2.0",id:331,method:"tools/call",
    params:{name:"billing.provider.events.get",arguments:{eventId:"evt-1"}},
  }}),{A2A_HUB_DB:db});
  assert.equal(response.status,200);
  assert.equal((await response.json()).result.isError,true);
  assert.equal(db.calls.some(x=>x.sql?.includes("FROM billing_provider_events")),false);
});


test("billing provider event detail REST lookup is tenant-bound and returns not-found for missing or foreign events", async () => {
  const db=dbMock({keyScopes:[...scopes,"billing:read"]});
  const response=await routeApiRequest(authorized("/v1/billing/events/evt-1"),{A2A_HUB_DB:db});
  assert.equal(response.status,404);
  assert.deepEqual(await response.json(),{error:"billing_event_not_found"});
  assert.ok(db.calls.some(x=>x.sql?.includes("FROM billing_provider_events WHERE tenant_id=? AND id=? LIMIT 1") &&
    x.args[0]==="tenant-1" && x.args[1]==="evt-1"));
});

test("billing provider event detail REST rejects insufficient scope before event lookup", async () => {
  const db=dbMock({keyScopes:[...scopes]});
  const response=await routeApiRequest(authorized("/v1/billing/events/evt-1"),{A2A_HUB_DB:db});
  assert.equal(response.status,403);
  assert.deepEqual(await response.json(),{error:"insufficient_scope"});
  assert.equal(db.calls.some(x=>x.sql?.includes("FROM billing_provider_events")),false);
});


test("MCP audit.events.list routes through the authenticated tenant-scoped audit query", async () => {
  const db=dbMock({keyScopes:[...scopes,"audit:read"]});
  const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{
    jsonrpc:"2.0",id:374,method:"tools/call",
    params:{name:"audit.events.list",arguments:{since:100,until:200,limit:10,action:"api_key.created"}},
  }}),{A2A_HUB_DB:db});
  assert.equal(response.status,200);
  assert.deepEqual((await response.json()).result.structuredContent,{items:[],nextCursor:null});
  assert.ok(db.calls.some(x=>x.sql?.includes("FROM audit_events WHERE tenant_id=?") && x.args[0]==="tenant-1"));
});

test("MCP audit.events.list denies missing audit:read before audit query", async () => {
  const db=dbMock({keyScopes:[...scopes]});
  const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{
    jsonrpc:"2.0",id:375,method:"tools/call",params:{name:"audit.events.list",arguments:{}},
  }}),{A2A_HUB_DB:db});
  assert.equal(response.status,200);
  assert.equal((await response.json()).result.isError,true);
  assert.equal(db.calls.some(x=>x.sql?.includes("FROM audit_events WHERE tenant_id=?")),false);
});


test("audit event detail REST route uses authenticated tenant binding", async () => {
 const db=dbMock({keyScopes:[...scopes,"audit:read"]});
 const response=await routeApiRequest(authorized("/v1/audit/events/audit-1"),{A2A_HUB_DB:db});
 assert.equal(response.status,404);
 assert.equal((await response.json()).error,"audit_event_not_found");
 const lookup=db.calls.find(x=>x.sql?.includes("FROM audit_events WHERE tenant_id=? AND id=? LIMIT 1"));
 assert.ok(lookup);
 assert.deepEqual(lookup.args,["tenant-1","audit-1"]);
});
