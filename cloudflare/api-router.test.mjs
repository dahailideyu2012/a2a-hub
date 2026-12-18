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

test("Remote MCP exposes tenant-scoped tasks.get, tasks.list and tasks.cancel",async()=>{const db=dbMock();const r=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:900,method:"tools/list"}}),{A2A_HUB_DB:db});const names=(await r.json()).result.tools.map(x=>x.name);for(const n of["tasks.get","tasks.list","tasks.cancel"])assert.ok(names.includes(n));});
test("MCP tasks.get derives tenant from authenticated identity",async()=>{const db=dbMock();const r=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:901,method:"tools/call",params:{name:"tasks.get",arguments:{taskId:"task-1"}}}}),{A2A_HUB_DB:db});const body=await r.json();assert.equal(body.result.isError,false);assert.equal(body.result.structuredContent,null);const q=db.calls.find(x=>x.sql?.includes("FROM a2a_tasks WHERE tenant_id=? AND id=? LIMIT 1"));assert.ok(q);assert.deepEqual(q.args,["tenant-1","task-1"]);});
test("MCP tasks.list uses tenant-bound status filters and stable cursor pagination",async()=>{const db=dbMock();const r=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:902,method:"tools/call",params:{name:"tasks.list",arguments:{contextId:"ctx-1",status:"working",limit:10,after:"task-0"}}}}),{A2A_HUB_DB:db});const body=await r.json();assert.equal(body.result.isError,false);const q=db.calls.find(x=>x.sql?.includes("FROM a2a_tasks")&&x.sql?.includes("ORDER BY id LIMIT ?"));assert.ok(q);assert.deepEqual(q.args,["tenant-1","task-0","ctx-1","working",11]);});
test("MCP tasks.list rejects invalid status before task query",async()=>{const db=dbMock();const r=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:903,method:"tools/call",params:{name:"tasks.list",arguments:{status:"unknown"}}}}),{A2A_HUB_DB:db});assert.equal((await r.json()).result.isError,true);assert.equal(db.calls.some(x=>x.sql?.includes("FROM a2a_tasks")),false);});
test("MCP task read and cancel tools recheck scopes at Worker boundary",async()=>{const deniedRead=dbMock({keyScopes:["tasks:write"]});const read=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:904,method:"tools/call",params:{name:"tasks.get",arguments:{taskId:"task-1"}}}}),{A2A_HUB_DB:deniedRead});assert.equal((await read.json()).result.isError,true);assert.equal(deniedRead.calls.some(x=>x.sql?.includes("FROM a2a_tasks")),false);const deniedCancel=dbMock({keyScopes:["tasks:read"]});const cancel=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:905,method:"tools/call",params:{name:"tasks.cancel",arguments:{taskId:"task-1"}}}}),{A2A_HUB_DB:deniedCancel});assert.equal((await cancel.json()).result.isError,true);assert.equal(deniedCancel.calls.some(x=>x.batch),false);});
test("MCP tasks.cancel binds both task writes to authenticated tenant",async()=>{const db=dbMock();const r=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:906,method:"tools/call",params:{name:"tasks.cancel",arguments:{taskId:"task-1"}}}}),{A2A_HUB_DB:db});assert.equal((await r.json()).result.structuredContent.status,"canceled");const batch=db.calls.find(x=>x.batch);assert.ok(batch);assert.deepEqual(batch.statements[0].args.slice(2),["tenant-1","task-1","tenant-1","task-1"]);assert.ok(batch.statements[1].args.includes("tenant-1"));});
test("MCP task tools reject caller-supplied tenant identifiers",async()=>{const db=dbMock();const r=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:907,method:"tools/call",params:{name:"tasks.get",arguments:{taskId:"task-1",tenantId:"tenant-2"}}}}),{A2A_HUB_DB:db});assert.equal((await r.json()).error.code,-32602);assert.equal(db.calls.some(x=>x.sql?.includes("FROM a2a_tasks")),false);});
