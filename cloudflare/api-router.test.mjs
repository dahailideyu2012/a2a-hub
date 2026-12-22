import test from "node:test";
import assert from "node:assert/strict";
import { routeApiRequest } from "./api-router.js";

const token = "a2a_live_" + "A".repeat(43);
const scopes = ["agents:read","agents:write","messages:send","messages:read","messages:cancel","tasks:write","tasks:read","tasks:cancel","usage:read","keys:read","keys:write","sessions:read","sessions:write","agents:read","usage:read"];
function dbMock({ rateLimit = true, usageError = false, keyScopes = scopes, usageEvent = null, auditEvent = null, subscriptionEvent = null, providerEvent = null, subscriptionEvents = [], agent = { id:"agent-1", tenant_id:"tenant-1", external_id:"a1", display_name:"Agent One", protocol:"a2a", endpoint:null, status:"active", capabilities_json:"{}", created_at:1, updated_at:1 } } = {}) {
 const calls=[];
 return {calls,async batch(statements){calls.push({batch:true,statements:statements.map((statement)=>({sql:statement.sql,args:statement.args}))});return statements.map(()=>({meta:{changes:1}}));},prepare(sql){return {bind(...args){return {sql,args,
  async first(){
   calls.push({sql,args});
   if(usageError && sql.includes("SUM(u.units)")) throw new Error("simulated D1 read failure");
   if(sql.includes("FROM usage_events WHERE tenant_id=? AND id=?")) return usageEvent;
   if(sql.includes("FROM audit_events WHERE tenant_id=? AND id=?")) return auditEvent;
   if(sql.includes("FROM subscription_events WHERE tenant_id=? AND id=?")) return subscriptionEvent;
   if(sql.includes("FROM billing_provider_events WHERE tenant_id=? AND id=?")) return providerEvent;
   if(sql.includes("api_rate_limits")) return rateLimit ? {count:1} : null; if(sql.includes("FROM api_keys k JOIN tenants")) return {key_id:"key-1",tenant_id:"tenant-1",scopes_json:JSON.stringify(keyScopes),expires_at:null,tenant_status:"active"};
   if(sql.includes("FROM agents WHERE tenant_id=? AND id=?")) return agent;
   return null;
  },
  async all(){calls.push({sql,args});return {results:sql.includes("FROM subscription_events")?subscriptionEvents:[]};},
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


test("Remote MCP billing invoice and subscription lists are tenant-bound and cursor-limited", async () => {
 const db=dbMock({keyScopes:["billing:read"]});
 const invoices=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:1340,method:"tools/call",params:{name:"billing.invoices.list",arguments:{limit:10}}}}),{A2A_HUB_DB:db});
 assert.equal((await invoices.json()).result.isError,false);
 const invoiceQuery=db.calls.find(x=>x.sql?.includes("FROM billing_invoices WHERE tenant_id=? ORDER BY created_at DESC"));
 assert.deepEqual(invoiceQuery.args,["tenant-1",11]);

 const subscriptions=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:1341,method:"tools/call",params:{name:"billing.subscriptions.list",arguments:{status:"active",planCode:"pro",limit:5}}}}),{A2A_HUB_DB:db});
 assert.equal((await subscriptions.json()).result.isError,false);
 const subscriptionQuery=db.calls.find(x=>x.sql?.includes("FROM subscriptions s JOIN plan_catalog p"));
 assert.deepEqual(subscriptionQuery.args,["tenant-1","active","active","pro","pro","","",null,null,null,null,6]);
});

test("Remote MCP billing invoice detail, summaries and provider event metadata remain tenant-bound", async () => {
 const db=dbMock({keyScopes:["billing:read"]});
 await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:1342,method:"tools/call",params:{name:"billing.invoices.get",arguments:{invoiceId:"inv-1"}}}}),{A2A_HUB_DB:db});
 assert.deepEqual(db.calls.find(x=>x.sql?.includes("FROM billing_invoices WHERE tenant_id=? AND id=?")).args,["tenant-1","inv-1"]);
 await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:1343,method:"tools/call",params:{name:"billing.invoices.summary",arguments:{}}}}),{A2A_HUB_DB:db});
 assert.deepEqual(db.calls.find(x=>x.sql?.includes("GROUP BY currency,status")).args,["tenant-1"]);
 await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:1344,method:"tools/call",params:{name:"billing.provider_events.list",arguments:{status:"applied",limit:10}}}}),{A2A_HUB_DB:db});
 const events=db.calls.find(x=>x.sql?.includes("FROM billing_provider_events WHERE tenant_id=?"));
 assert.deepEqual(events.args,["tenant-1","","applied",11]);
 assert.doesNotMatch(events.sql,/payload|secret|signature/i);
});

test("Remote MCP billing read tools reject missing billing:read before tenant queries", async () => {
 const db=dbMock({keyScopes:["usage:read"]});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:1345,method:"tools/call",params:{name:"billing.invoices.list",arguments:{}}}}),{A2A_HUB_DB:db});
 assert.equal((await response.json()).result.isError,true);
 assert.equal(db.calls.some(x=>x.sql?.includes("FROM billing_invoices WHERE tenant_id=?")),false);
});

 
test("Remote MCP agents.usage.daily requires agents:read and usage:read and binds tenant", async () => {
 const db=dbMock({keyScopes:["agents:read","usage:read"]});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:1601,method:"tools/call",params:{name:"agents.usage.daily",arguments:{agentId:"agent-1",since:100,until:200}}}}),{A2A_HUB_DB:db});
 assert.equal((await response.json()).result.isError,false);
 const query=db.calls.find(x=>x.sql?.includes("FROM usage_events u INNER JOIN agents a")&&x.sql?.includes("GROUP BY day"));
 assert.ok(query); assert.deepEqual(query.args,["tenant-1","agent-1",100,200,"",""]);
});
test("Remote MCP api_keys.usage.daily requires keys:read and usage:read and binds tenant", async () => {
 const db=dbMock({keyScopes:["keys:read","usage:read"]});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:1602,method:"tools/call",params:{name:"api_keys.usage.daily",arguments:{apiKeyId:"key-1",since:100,until:200}}}}),{A2A_HUB_DB:db});
 assert.equal((await response.json()).result.isError,false);
 const query=db.calls.find(x=>x.sql?.includes("FROM api_keys k INNER JOIN usage_events u")&&x.sql?.includes("GROUP BY day"));
 assert.ok(query); assert.deepEqual(query.args,["tenant-1","key-1",100,200,"",""]);
});
test("Remote MCP daily usage tools deny missing resource scope before queries", async () => {
 const agentDb=dbMock({keyScopes:["usage:read"]});
 const agent=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:1603,method:"tools/call",params:{name:"agents.usage.daily",arguments:{agentId:"agent-1"}}}}),{A2A_HUB_DB:agentDb});
 assert.equal((await agent.json()).result.isError,true);
 assert.equal(agentDb.calls.some(x=>x.sql?.includes("FROM usage_events u INNER JOIN agents a")),false);
 const keyDb=dbMock({keyScopes:["usage:read"]});
 const key=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:1604,method:"tools/call",params:{name:"api_keys.usage.daily",arguments:{apiKeyId:"key-1"}}}}),{A2A_HUB_DB:keyDb});
 assert.equal((await key.json()).result.isError,true);
 assert.equal(keyDb.calls.some(x=>x.sql?.includes("FROM api_keys k INNER JOIN usage_events u")&&x.sql?.includes("GROUP BY day")),false);
});


test("Remote MCP usage.events.get returns a safe tenant-bound event projection", async () => {
 const event={id:"event-1",event_type:"task.submitted",units:2,agent_id:"agent-1",occurred_at:200};
 const db=dbMock({keyScopes:["usage:read"],usageEvent:event});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:1801,method:"tools/call",params:{name:"usage.events.get",arguments:{eventId:"event-1"}}}}),{A2A_HUB_DB:db});
 const body=await response.json();
 assert.equal(body.result.isError,false);
 assert.deepEqual(body.result.structuredContent,{id:"event-1",eventType:"task.submitted",units:2,agentId:"agent-1",occurredAt:200});
 const query=db.calls.find(x=>x.sql?.includes("FROM usage_events WHERE tenant_id=? AND id=?"));
 assert.deepEqual(query.args,["tenant-1","event-1"]);
 assert.doesNotMatch(query.sql,/api_key_id|request_id|payload|secret/i);
});

test("Remote MCP usage.events.get denies missing usage scope before event lookup", async () => {
 const db=dbMock({keyScopes:["agents:read"],usageEvent:{id:"event-1"}});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:1802,method:"tools/call",params:{name:"usage.events.get",arguments:{eventId:"event-1"}}}}),{A2A_HUB_DB:db});
 assert.equal((await response.json()).result.isError,true);
 assert.equal(db.calls.some(x=>x.sql?.includes("FROM usage_events WHERE tenant_id=? AND id=?")),false);
});


test("Remote MCP audit.events.get returns a tenant-bound safe audit projection", async () => {
 const event={id:"audit-1",actor_key_id:"key-actor",action:"api_key.revoked",resource_type:"api_key",resource_id:"key-1",outcome:"success",metadata_json:'{"reasonCode":"incident"}',occurred_at:300};
 const db=dbMock({keyScopes:["audit:read"],auditEvent:event});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:1901,method:"tools/call",params:{name:"audit.events.get",arguments:{eventId:"audit-1"}}}}),{A2A_HUB_DB:db});
 const body=await response.json();
 assert.equal(body.result.isError,false);
 assert.deepEqual(body.result.structuredContent,{id:"audit-1",actorKeyId:"key-actor",action:"api_key.revoked",resourceType:"api_key",resourceId:"key-1",outcome:"success",metadata:{reasonCode:"incident"},occurredAt:300});
 const query=db.calls.find(x=>x.sql?.includes("FROM audit_events WHERE tenant_id=? AND id=?"));
 assert.deepEqual(query.args,["tenant-1","audit-1"]);
 assert.doesNotMatch(query.sql,/idempotency_key|raw_key|secret|token/i);
});

test("Remote MCP audit.events.get denies missing audit scope before event lookup", async () => {
 const db=dbMock({keyScopes:["usage:read"],auditEvent:{id:"audit-1"}});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:1902,method:"tools/call",params:{name:"audit.events.get",arguments:{eventId:"audit-1"}}}}),{A2A_HUB_DB:db});
 assert.equal((await response.json()).result.isError,true);
 assert.equal(db.calls.some(x=>x.sql?.includes("FROM audit_events WHERE tenant_id=? AND id=?")),false);
});


test("Remote MCP billing.subscription_events.get returns a safe tenant-bound event projection", async () => {
 const event={id:"sub-event-1",subscription_id:"sub-1",event_type:"subscription.renewed",from_status:"active",to_status:"active",occurred_at:400,idempotency_key:"must-not-leak"};
 const db=dbMock({keyScopes:["billing:read"],subscriptionEvent:event});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:2001,method:"tools/call",params:{name:"billing.subscription_events.get",arguments:{eventId:"sub-event-1"}}}}),{A2A_HUB_DB:db});
 const body=await response.json();
 assert.equal(body.result.isError,false);
 assert.deepEqual(body.result.structuredContent,{id:"sub-event-1",subscriptionId:"sub-1",eventType:"subscription.renewed",fromStatus:"active",toStatus:"active",occurredAt:400});
 const query=db.calls.find(x=>x.sql?.includes("FROM subscription_events WHERE tenant_id=? AND id=?"));
 assert.deepEqual(query.args,["tenant-1","sub-event-1"]);
 assert.doesNotMatch(query.sql,/idempotency_key|metadata_json|payload/i);
});

test("Remote MCP billing.subscription_events.get denies missing billing scope before event lookup", async () => {
 const db=dbMock({keyScopes:["usage:read"],subscriptionEvent:{id:"sub-event-1"}});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:2002,method:"tools/call",params:{name:"billing.subscription_events.get",arguments:{eventId:"sub-event-1"}}}}),{A2A_HUB_DB:db});
 assert.equal((await response.json()).result.isError,true);
 assert.equal(db.calls.some(x=>x.sql?.includes("FROM subscription_events WHERE tenant_id=? AND id=?")),false);
});


test("Remote MCP billing.subscription_events.list applies tenant-scoped filters and cursor pagination", async () => {
 const db=dbMock({keyScopes:["billing:read"],subscriptionEvents:[{id:"sub-event-2",subscription_id:"sub-1",event_type:"subscription.updated",from_status:"active",to_status:"past_due",occurred_at:500}]});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:2101,method:"tools/call",params:{name:"billing.subscription_events.list",arguments:{since:100,until:600,limit:10,subscriptionId:"sub-1",eventType:"subscription.updated",fromStatus:"active",toStatus:"past_due"}}}}),{A2A_HUB_DB:db});
 const body=await response.json();
 assert.equal(body.result.isError,false);
 assert.deepEqual(body.result.structuredContent,{items:[{id:"sub-event-2",subscriptionId:"sub-1",eventType:"subscription.updated",fromStatus:"active",toStatus:"past_due",occurredAt:500}],nextCursor:null});
 const query=db.calls.find(x=>x.sql?.includes("FROM subscription_events WHERE"));
 assert.deepEqual(query.args,["tenant-1",100,600,"sub-1","sub-1","subscription.updated","subscription.updated","active","active","past_due","past_due",11]);
});

test("Remote MCP billing.subscription_events.list denies missing billing scope before event query", async () => {
 const db=dbMock({keyScopes:["usage:read"]});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:2102,method:"tools/call",params:{name:"billing.subscription_events.list",arguments:{limit:10}}}}),{A2A_HUB_DB:db});
 assert.equal((await response.json()).result.isError,true);
 assert.equal(db.calls.some(x=>x.sql?.includes("FROM subscription_events WHERE")),false);
});


test("Remote MCP billing.provider_events.get returns safe tenant-bound provider metadata", async () => {
 const event={id:"provider-event-1",provider:"stripe",provider_event_id:"evt_1",event_type:"invoice.paid",status:"applied",received_at:100,processed_at:110,rejection_code:null,payload_digest:"must-not-leak"};
 const db=dbMock({keyScopes:["billing:read"],providerEvent:event});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:2201,method:"tools/call",params:{name:"billing.provider_events.get",arguments:{eventId:"provider-event-1"}}}}),{A2A_HUB_DB:db});
 const body=await response.json();
 assert.equal(body.result.isError,false);
 assert.deepEqual(body.result.structuredContent,{id:"provider-event-1",provider:"stripe",providerEventId:"evt_1",type:"invoice.paid",status:"applied",receivedAt:100,processedAt:110,rejectionCode:null});
 const query=db.calls.find(x=>x.sql?.includes("FROM billing_provider_events WHERE tenant_id=? AND id=?"));
 assert.deepEqual(query.args,["tenant-1","provider-event-1"]);
 assert.doesNotMatch(query.sql,/payload|digest|signature/i);
});

test("Remote MCP billing.provider_events.get denies missing billing scope before event lookup", async () => {
 const db=dbMock({keyScopes:["usage:read"],providerEvent:{id:"provider-event-1"}});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:2202,method:"tools/call",params:{name:"billing.provider_events.get",arguments:{eventId:"provider-event-1"}}}}),{A2A_HUB_DB:db});
 assert.equal((await response.json()).result.isError,true);
 assert.equal(db.calls.some(x=>x.sql?.includes("FROM billing_provider_events WHERE tenant_id=? AND id=?")),false);
});


test("Remote MCP billing.provider_events.list forwards bounded received-time filters", async () => {
 const db=dbMock({keyScopes:["billing:read"]});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:2301,method:"tools/call",params:{name:"billing.provider_events.list",arguments:{since:100,until:200,limit:10,status:"applied",type:"invoice.paid"}}}}),{A2A_HUB_DB:db});
 const body=await response.json();
 assert.equal(body.result.isError,false);
 const query=db.calls.find(x=>x.sql?.includes("FROM billing_provider_events WHERE"));
 assert.deepEqual(query.args,["tenant-1","","applied","invoice.paid",100,200,11]);
 assert.ok(query.sql.includes("received_at>=?"));
 assert.ok(query.sql.includes("received_at<?"));
});

test("Remote MCP billing.provider_events.list denies missing billing scope before provider-event query", async () => {
 const db=dbMock({keyScopes:["usage:read"]});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:2302,method:"tools/call",params:{name:"billing.provider_events.list",arguments:{since:100,until:200}}}}),{A2A_HUB_DB:db});
 assert.equal((await response.json()).result.isError,true);
 assert.equal(db.calls.some(x=>x.sql?.includes("FROM billing_provider_events WHERE")),false);
});


test("Remote MCP billing.provider_events.summary returns tenant-scoped safe aggregates", async () => {
 const db=dbMock({keyScopes:["billing:read"]});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:2401,method:"tools/call",params:{name:"billing.provider_events.summary",arguments:{since:100,until:200}}}}),{A2A_HUB_DB:db});
 const body=await response.json();
 assert.equal(body.result.isError,false);
 assert.deepEqual(body.result.structuredContent,{groups:[]});
 const query=db.calls.find(x=>x.sql?.includes("FROM billing_provider_events WHERE"));
 assert.deepEqual(query.args,["tenant-1",100,200]);
 assert.ok(query.sql.includes("GROUP BY status,event_type"));
 assert.doesNotMatch(query.sql,/payload|digest|signature/i);
});

test("Remote MCP billing.provider_events.summary denies missing billing scope before aggregate query", async () => {
 const db=dbMock({keyScopes:["usage:read"]});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:2402,method:"tools/call",params:{name:"billing.provider_events.summary",arguments:{}}}}),{A2A_HUB_DB:db});
 assert.equal((await response.json()).result.isError,true);
 assert.equal(db.calls.some(x=>x.sql?.includes("FROM billing_provider_events WHERE")),false);
});


test("Remote MCP billing.provider_events.daily_summary returns tenant-scoped daily counts",async()=>{
 const db=dbMock({keyScopes:["billing:read"]});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:2501,method:"tools/call",params:{name:"billing.provider_events.daily_summary",arguments:{since:100,until:200}}}}),{A2A_HUB_DB:db});
 const body=await response.json();
 assert.equal(body.result.isError,false);
 assert.deepEqual(body.result.structuredContent,{days:[]});
 const query=db.calls.find(x=>x.sql?.includes("FROM billing_provider_events WHERE tenant_id=? AND received_at>=?"));
 assert.ok(query); assert.deepEqual(query.args,["tenant-1",100,200]);
 assert.ok(query.sql.includes("GROUP BY day,status"));
 assert.doesNotMatch(query.sql,/payload|digest|signature/i);
});

test("Remote MCP billing.provider_events.daily_summary denies missing billing scope before query",async()=>{
 const db=dbMock({keyScopes:["usage:read"]});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:2502,method:"tools/call",params:{name:"billing.provider_events.daily_summary",arguments:{since:100,until:200}}}}),{A2A_HUB_DB:db});
 assert.equal((await response.json()).result.isError,true);
 assert.equal(db.calls.some(x=>x.sql?.includes("FROM billing_provider_events WHERE tenant_id=? AND received_at>=?")),false);
});

test("Remote MCP audit analytics enforce audit scope and tenant-bound queries",async()=>{
 const db=dbMock({keyScopes:["audit:read"]});
 const calls=[
  {name:"audit.events.daily_summary",match:"GROUP BY day,action,outcome"},
  {name:"audit.events.actor_summary",match:"GROUP BY actor_key_id,action,outcome"},
  {name:"audit.events.resource_summary",match:"GROUP BY resource_type,action,outcome"},
  {name:"audit.events.outcome_summary",match:"GROUP BY outcome"},
  {name:"audit.events.top_actions",match:"ORDER BY event_count DESC,action ASC,outcome ASC"},
 ];
 for(let i=0;i<calls.length;i++){
  const item=calls[i];
  const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:2000+i,method:"tools/call",params:{name:item.name,arguments:{since:100,until:200,...(item.name==="audit.events.top_actions"?{limit:10}:{})}}}}),{A2A_HUB_DB:db});
  assert.equal((await response.json()).result.isError,false,item.name);
  const query=db.calls.find(x=>x.sql?.includes(item.match));
  assert.ok(query,item.name);
  assert.deepEqual(query.args,item.name==="audit.events.top_actions"?["tenant-1",100,200,10]:["tenant-1",100,200]);
 }
 const denied=dbMock({keyScopes:["billing:read"]});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:2004,method:"tools/call",params:{name:"audit.events.actor_summary",arguments:{since:100,until:200}}}}),{A2A_HUB_DB:denied});
 assert.equal((await response.json()).result.isError,true);
 assert.equal(denied.calls.some(x=>x.sql?.includes("FROM audit_events WHERE tenant_id=?")),false);
});


test("Remote MCP tenant usage analytics enforce scopes and tenant fences",async()=>{
 const db=dbMock({keyScopes:["usage:read","agents:read","keys:read"]});
 const calls=[
  {name:"usage.daily_summary",args:{since:100,until:200},match:"strftime('%Y-%m-%d'"},
  {name:"usage.event_type_summary",args:{since:100,until:200},match:"GROUP BY event_type"},
  {name:"usage.hourly_summary",args:{since:100,until:200},match:"strftime('%Y-%m-%dT%H:00:00Z'"},
  {name:"usage.agents.summary",args:{since:100,until:200,limit:10},match:"FROM agents a INNER JOIN usage_events"},
  {name:"usage.api_keys.summary",args:{since:100,until:200,limit:10},match:"FROM api_keys k INNER JOIN usage_events"},
 ];
 for(let i=0;i<calls.length;i++){const item=calls[i];const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:3100+i,method:"tools/call",params:{name:item.name,arguments:item.args}}}),{A2A_HUB_DB:db});assert.equal((await response.json()).result.isError,false,item.name);const query=db.calls.find(x=>x.sql?.includes(item.match));assert.ok(query,item.name);assert.ok(query.args.includes("tenant-1"),item.name);}
 const deniedAgent=dbMock({keyScopes:["usage:read"]});const agentResponse=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:3110,method:"tools/call",params:{name:"usage.agents.summary",arguments:{since:100,until:200}}}}),{A2A_HUB_DB:deniedAgent});assert.equal((await agentResponse.json()).result.isError,true);assert.equal(deniedAgent.calls.some(x=>x.sql?.includes("FROM agents a INNER JOIN usage_events")),false);
 const deniedKey=dbMock({keyScopes:["usage:read"]});const keyResponse=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:3111,method:"tools/call",params:{name:"usage.api_keys.summary",arguments:{since:100,until:200}}}}),{A2A_HUB_DB:deniedKey});assert.equal((await keyResponse.json()).result.isError,true);assert.equal(deniedKey.calls.some(x=>x.sql?.includes("FROM api_keys k INNER JOIN usage_events")),false);
 const listed=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:3112,method:"tools/list"}}),{A2A_HUB_DB:db});const names=(await listed.json()).result.tools.map(x=>x.name);for(const item of calls)assert.ok(names.includes(item.name));assert.equal(new Set(names).size,names.length);
});


test("Remote MCP invoice collection analytics enforce billing scope and tenant fences",async()=>{
 const db=dbMock({keyScopes:["billing:read"]});
 const calls=[
  {name:"billing.invoices.collection_daily",match:"FROM billing_invoices WHERE tenant_id=? AND status='paid'"},
  {name:"billing.invoices.payment_latency",match:"FROM billing_invoices WHERE tenant_id=? AND status='paid'"},
  {name:"billing.invoices.collection_rate",match:"FROM billing_invoices WHERE tenant_id=? AND status IN"},
 ];
 for(let i=0;i<calls.length;i++){
  const item=calls[i];
  const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:4100+i,method:"tools/call",params:{name:item.name,arguments:{since:100,until:200}}}}),{A2A_HUB_DB:db});
  assert.equal((await response.json()).result.isError,false,item.name);
  const query=db.calls.find(x=>x.sql?.includes(item.match));
  assert.ok(query,item.name);
  assert.equal(query.args[0],"tenant-1");
 }
 const denied=dbMock({keyScopes:["usage:read"]});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:4110,method:"tools/call",params:{name:"billing.invoices.collection_daily",arguments:{since:100,until:200}}}}),{A2A_HUB_DB:denied});
 assert.equal((await response.json()).result.isError,true);
 assert.equal(denied.calls.some(x=>x.sql?.includes("FROM billing_invoices WHERE tenant_id=? AND status='paid'")),false);
 const listed=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:4111,method:"tools/list"}}),{A2A_HUB_DB:db});
 const names=(await listed.json()).result.tools.map(x=>x.name);
 for(const item of calls)assert.ok(names.includes(item.name));
});


test("Remote MCP API key operations analytics enforce keys scope and tenant fences", async () => {
 const db=dbMock({keyScopes:["keys:read"]});
 const calls=[
  {name:"api_keys.expiry_horizon",match:"FROM api_keys WHERE tenant_id=? AND status='active'"},
  {name:"api_keys.age_summary",match:"FROM api_keys WHERE tenant_id=? AND status='active'"},
  {name:"api_keys.scope_distribution",match:"FROM api_keys k JOIN json_each"},
 ];
 for(let i=0;i<calls.length;i++){
  const item=calls[i];
  const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:7100+i,method:"tools/call",params:{name:item.name,arguments:{}}}}),{A2A_HUB_DB:db});
  assert.equal((await response.json()).result.isError,false,item.name);
  const query=db.calls.find(x=>x.sql?.includes(item.match));
  assert.ok(query,item.name);
  assert.ok(query.args.includes("tenant-1"),item.name);
 }
 const denied=dbMock({keyScopes:["usage:read"]});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:7110,method:"tools/call",params:{name:"api_keys.expiry_horizon",arguments:{}}}}),{A2A_HUB_DB:denied});
 assert.equal((await response.json()).result.isError,true);
 assert.equal(denied.calls.some(x=>x.sql?.includes("FROM api_keys WHERE tenant_id=? AND status='active'")),false);
 const listed=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:7120,method:"tools/list"}}),{A2A_HUB_DB:db});
 const names=(await listed.json()).result.tools.map(x=>x.name);
 for(const item of calls)assert.ok(names.includes(item.name));
 assert.equal(new Set(names).size,names.length);
});


test("tasks:read analytics tools enforce scope, tenant fences and registry uniqueness",async()=>{
 const db=dbMock({keyScopes:["tasks:read"]});
 const calls=[
  {name:"tasks.status_summary",match:"SELECT status,COUNT(*) AS task_count"},
  {name:"tasks.created_daily",match:"strftime('%Y-%m-%d',created_at,'unixepoch') AS day,status"},
  {name:"tasks.completion_latency",match:"status='completed' AND completed_at IS NOT NULL"},
 ];
 for(let i=0;i<calls.length;i++){
  const item=calls[i];
  const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:8300+i,method:"tools/call",params:{name:item.name,arguments:{since:100,until:200}}}}),{A2A_HUB_DB:db});
  assert.equal((await response.json()).result.isError,false,item.name);
  const query=db.calls.find(x=>x.sql?.includes(item.match));
  assert.ok(query,item.name);
  assert.ok(query.args.includes("tenant-1"),item.name);
 }
 const denied=dbMock({keyScopes:["usage:read"]});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:8310,method:"tools/call",params:{name:calls[0].name,arguments:{since:100,until:200}}}}),{A2A_HUB_DB:denied});
 assert.equal((await response.json()).result.isError,true);
 assert.equal(denied.calls.some(x=>x.sql?.includes(calls[0].match)),false);
 const listed=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:8320,method:"tools/list"}}),{A2A_HUB_DB:db});
 const names=(await listed.json()).result.tools.map(x=>x.name);
 for(const item of calls)assert.ok(names.includes(item.name));
 assert.equal(new Set(names).size,names.length);
});

test("task outbox and execution lease analytics enforce tasks scope and tenant fences",async()=>{
 const db=dbMock({keyScopes:["tasks:read"]});
 const calls=[
  {name:"tasks.outbox_status_summary",args:{},match:"FROM task_outbox WHERE tenant_id=?"},
  {name:"tasks.outbox_daily",args:{since:100,until:200},match:"FROM task_outbox WHERE tenant_id=? AND created_at>=?"},
  {name:"tasks.execution_lease_summary",args:{asOf:200},match:"FROM a2a_tasks WHERE tenant_id=? AND status='working'"},
 ];
 for(let i=0;i<calls.length;i++){
  const item=calls[i];
  const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:9200+i,method:"tools/call",params:{name:item.name,arguments:item.args}}}),{A2A_HUB_DB:db});
  assert.equal((await response.json()).result.isError,false,item.name);
  const query=db.calls.find(x=>x.sql?.includes(item.match));
  assert.ok(query,item.name);
  assert.ok(query.args.includes("tenant-1"),item.name);
 }
 const denied=dbMock({keyScopes:["usage:read"]});
 const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:9210,method:"tools/call",params:{name:calls[0].name,arguments:{}}}}),{A2A_HUB_DB:denied});
 assert.equal((await response.json()).result.isError,true);
 assert.equal(denied.calls.some(x=>x.sql?.includes("FROM task_outbox WHERE tenant_id=?")),false);
 const listed=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:9220,method:"tools/list"}}),{A2A_HUB_DB:db});
 const names=(await listed.json()).result.tools.map(x=>x.name);
 for(const item of calls)assert.ok(names.includes(item.name));
 assert.equal(new Set(names).size,names.length);
});

test("API-key governance analytics enforce keys/audit scopes and tenant fences",async()=>{
 const db=dbMock({keyScopes:["keys:read","audit:read"]});
 const calls=[
  {name:"api_keys.last_used_horizon",args:{},match:"last_used_at IS NULL"},
  {name:"api_keys.created_daily",args:{since:100,until:200},match:"FROM api_keys WHERE tenant_id=? AND created_at>=?"},
  {name:"api_keys.revocation_daily",args:{since:100,until:200},match:"action='api_key.revoked'"},
 ];
 for(let i=0;i<calls.length;i++){
  const item=calls[i];
  const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:9500+i,method:"tools/call",params:{name:item.name,arguments:item.args}}}),{A2A_HUB_DB:db});
  assert.equal((await response.json()).result.isError,false,item.name);
  const query=db.calls.find(x=>x.sql?.includes(item.match));
  assert.ok(query,item.name);
  assert.ok(query.args.includes("tenant-1"),item.name);
 }
 const deniedKeys=dbMock({keyScopes:["usage:read"]});
 const deniedKey=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:9510,method:"tools/call",params:{name:calls[0].name,arguments:{}}}}),{A2A_HUB_DB:deniedKeys});
 assert.equal((await deniedKey.json()).result.isError,true);
 assert.equal(deniedKeys.calls.some(x=>x.sql?.includes(calls[0].match)),false);
 const deniedAudit=dbMock({keyScopes:["keys:read"]});
 const deniedRevocation=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:9511,method:"tools/call",params:{name:calls[2].name,arguments:calls[2].args}}}),{A2A_HUB_DB:deniedAudit});
 assert.equal((await deniedRevocation.json()).result.isError,true);
 assert.equal(deniedAudit.calls.some(x=>x.sql?.includes(calls[2].match)),false);
 const listed=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:9520,method:"tools/list"}}),{A2A_HUB_DB:db});
 const names=(await listed.json()).result.tools.map(x=>x.name);
 for(const item of calls)assert.ok(names.includes(item.name));
 assert.equal(new Set(names).size,names.length);
});


test("billing operations analytics enforce billing scope and authenticated tenant fences", async () => {
 const db=dbMock({keyScopes:["billing:read"]});
 const calls=[
  {name:"billing.subscriptions.renewal_horizon",args:{},match:"FROM subscriptions WHERE tenant_id=? AND status IN ('active','trialing','past_due')"},
  {name:"billing.subscriptions.created_daily",args:{since:100,until:200},match:"FROM subscriptions WHERE tenant_id=? AND created_at>=?"},
  {name:"billing.provider_events.failure_daily",args:{since:100,until:200},match:"FROM billing_provider_events WHERE tenant_id=? AND status='rejected'"},
 ];
 for(let i=0;i<calls.length;i++){
  const item=calls[i];
  const response=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:9600+i,method:"tools/call",params:{name:item.name,arguments:item.args}}}),{A2A_HUB_DB:db});
  assert.equal((await response.json()).result.isError,false,item.name);
  const query=db.calls.find(x=>x.sql?.includes(item.match));
  assert.ok(query,item.name);
  assert.ok(query.args.includes("tenant-1"),item.name);
 }
 const denied=dbMock({keyScopes:["usage:read"]});
 const deniedResponse=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:9610,method:"tools/call",params:{name:calls[0].name,arguments:{}}}}),{A2A_HUB_DB:denied});
 assert.equal((await deniedResponse.json()).result.isError,true);
 assert.equal(denied.calls.some(x=>x.sql?.includes("FROM subscriptions WHERE tenant_id=? AND status IN ('active','trialing','past_due')")),false);
 const listed=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:9620,method:"tools/list"}}),{A2A_HUB_DB:db});
 const names=(await listed.json()).result.tools.map(x=>x.name);
 for(const item of calls)assert.ok(names.includes(item.name));
 assert.equal(new Set(names).size,names.length);
});

test("Agent registry analytics enforce agents:read before tenant-bound D1 queries",async()=>{
 const db=dbMock();
 const allowed=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:701,method:"tools/call",params:{name:"agents.registry.status_summary",arguments:{}}}}),{A2A_HUB_DB:db});
 assert.equal((await allowed.json()).result.isError,false);
 assert.ok(db.calls.some(x=>x.sql?.includes("FROM agents WHERE tenant_id=? GROUP BY status,protocol")));
 const deniedDb=dbMock({keyScopes:["messages:read"]});
 const denied=await routeApiRequest(authorized("/mcp",{method:"POST",body:{jsonrpc:"2.0",id:702,method:"tools/call",params:{name:"agents.registry.created_daily",arguments:{since:10,until:20}}}}),{A2A_HUB_DB:deniedDb});
 assert.equal((await denied.json()).result.isError,true);
 assert.equal(deniedDb.calls.some(x=>x.sql?.includes("FROM agents WHERE tenant_id=? AND created_at")),false);
});

test("five operational APIs require explicit operations scopes and remain tenant-bound", async () => {
 const db=dbMock({keyScopes:["operations:read","operations:write"]});
 const cases=[
  {path:"/v1/agents/operations/stale-sweep",method:"POST",body:{limit:5},sql:"UPDATE agents SET status='unavailable'"},
  {path:"/v1/a2a/tasks/operations/recover-expired",method:"POST",body:{limit:5},sql:"UPDATE a2a_tasks SET status=CASE"},
  {path:"/v1/messages/dead-letters?limit=5",method:"GET",sql:"FROM delivery_outbox WHERE tenant_id=? AND status='dead'"},
  {path:"/v1/messages/dead-letters/outbox-1/requeue",method:"POST",sql:"UPDATE delivery_outbox SET status='pending'"},
  {path:"/v1/api-keys/security-posture",method:"GET",sql:"FROM api_keys WHERE tenant_id=?"},
  {path:"/v1/operations/scheduler/lanes",method:"GET",sql:"FROM automation_tasks GROUP BY lane,status"},
 ];
 for (const item of cases) {
  const response=await routeApiRequest(authorized(item.path,{method:item.method,body:item.body}),{A2A_HUB_DB:db});
  assert.equal(response.status,200,item.path);
  assert.ok(db.calls.some(x=>x.sql?.includes(item.sql)),item.path);
 }
 const denied=dbMock({keyScopes:["agents:read"]});
 const deniedResponse=await routeApiRequest(authorized("/v1/operations/scheduler/lanes"),{A2A_HUB_DB:denied});
 assert.equal(deniedResponse.status,403);
 assert.equal(denied.calls.some(x=>x.sql?.includes("FROM automation_tasks GROUP BY lane,status")),false);
});
test("operational API rejects duplicate/empty query and invalid body before operation query", async () => {
 const db=dbMock({keyScopes:["operations:read","operations:write"]});
 const badQuery=await routeApiRequest(authorized("/v1/messages/dead-letters?limit=&limit=2"),{A2A_HUB_DB:db});
 assert.equal(badQuery.status,400);
 const badBody=await routeApiRequest(authorized("/v1/agents/operations/stale-sweep",{method:"POST",body:{limit:501}}),{A2A_HUB_DB:db});
 assert.equal(badBody.status,400);
 assert.equal(db.calls.some(x=>x.sql?.includes("UPDATE agents SET status='unavailable'")),false);
});
