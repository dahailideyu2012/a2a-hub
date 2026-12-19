import test from "node:test";
import assert from "node:assert/strict";
import { createMcpHandler, TOOL_DEFINITIONS } from "./mcp-server.js";

const identity = { tenantId: "tenant-1", scopes: ["agents:read", "messages:send", "tasks:write", "usage:read"] };
function req(body, headers = {}) {
 return new Request("https://hub/mcp", { method:"POST", headers:{"content-type":"application/json","accept":"application/json, text/event-stream","MCP-Protocol-Version":"2025-06-18",...headers}, body:JSON.stringify(body) });
}
test("initialize negotiates a supported MCP protocol and advertises tools capability", async () => {
 const handle=createMcpHandler();
 const response=await handle(req({jsonrpc:"2.0",id:1,method:"initialize",params:{protocolVersion:"2025-06-18"}}),identity);
 const body=await response.json();
 assert.equal(body.result.protocolVersion,"2025-06-18");
 assert.equal(response.headers.get("MCP-Protocol-Version"),"2025-06-18");
 assert.equal(body.result.capabilities.tools.listChanged,false);
});
test("tools/list exposes stable schemas without tenant data", async () => {
 const handle=createMcpHandler();
 const body=await (await handle(req({jsonrpc:"2.0",id:2,method:"tools/list"}),identity)).json();
 assert.deepEqual(body.result.tools.map(x=>x.name),TOOL_DEFINITIONS.map(x=>x.name));
});
test("tools/call passes verified tenant identity to service and returns structured content", async () => {
 let seen;
 const handle=createMcpHandler({services:{discoverAgents:async (auth,args)=>{seen={auth,args};return {items:[{id:"a1"}]};}}});
 const body=await (await handle(req({jsonrpc:"2.0",id:"c1",method:"tools/call",params:{name:"agents.discover",arguments:{capability:"vision"}}}),identity)).json();
 assert.equal(seen.auth.tenantId,"tenant-1");
 assert.equal(seen.args.capability,"vision");
 assert.equal(body.result.structuredContent.items[0].id,"a1");
});
test("tool scopes are enforced before invoking the service", async () => {
 let called=false;
 const handle=createMcpHandler({services:{sendMessage:async()=>{called=true;}}});
 const body=await (await handle(req({jsonrpc:"2.0",id:3,method:"tools/call",params:{name:"messages.send",arguments:{}}}),{tenantId:"tenant-1",scopes:["agents:read"]})).json();
 assert.equal(body.result.isError,true);
 assert.equal(called,false);
});
test("rejects invalid JSON-RPC, non-JSON media and oversized requests", async () => {
 const handle=createMcpHandler();
 assert.equal((await handle(new Request("https://hub/mcp",{method:"POST",headers:{"content-type":"text/plain"},body:"x"}),identity)).status,415);
 assert.equal((await handle(req({jsonrpc:"1.0",id:1,method:"ping"}),identity)).status,400);
 const large=await handle(new Request("https://hub/mcp",{method:"POST",headers:{"content-type":"application/json","accept":"application/json, text/event-stream"},body:" ".repeat(131073)}),identity);
 assert.equal(large.status,413);
});
test("notifications return no content and unknown methods use JSON-RPC errors", async () => {
 const handle=createMcpHandler();
 assert.equal((await handle(req({jsonrpc:"2.0",method:"notifications/initialized"}),identity)).status,202);
 const body=await (await handle(req({jsonrpc:"2.0",id:4,method:"no/such/method"}),identity)).json();
 assert.equal(body.error.code,-32601);
});

test("tool arguments are validated before invoking the service", async () => {
  let called = false;
  const handle = createMcpHandler({ services: { discoverAgents: async () => { called = true; return []; } } });
  const missing = await handle(req({jsonrpc:"2.0",id:10,method:"tools/call",params:{name:"agents.discover",arguments:{}}}), identity);
  assert.equal((await missing.json()).error.code, -32602);
  const extra = await handle(req({jsonrpc:"2.0",id:11,method:"tools/call",params:{name:"agents.discover",arguments:{capability:"vision",unexpected:true}}}), identity);
  assert.equal((await extra.json()).error.code, -32602);
  assert.equal(called, false);
});
test("unknown protocol versions negotiate to the supported fallback", async () => {
  const handle = createMcpHandler();
  const body = await (await handle(req({jsonrpc:"2.0",id:12,method:"initialize",params:{protocolVersion:"2099-01-01"}}), identity)).json();
  assert.equal(body.result.protocolVersion, "2025-06-18");
});

test("Streamable HTTP GET is explicitly unsupported for this stateless server", async () => {
 const handle=createMcpHandler();
 const response=await handle(new Request("https://hub/mcp",{method:"GET"}),identity);
 assert.equal(response.status,405);
 assert.equal(response.headers.get("allow"),"POST");
});
test("POST requires both JSON and event-stream in Accept", async () => {
 const handle=createMcpHandler();
 const response=await handle(req({jsonrpc:"2.0",id:20,method:"ping"},{accept:"application/json"}),identity);
 assert.equal(response.status,406);
});
test("non-initialize requests require a supported MCP-Protocol-Version header", async () => {
 const handle=createMcpHandler();
 const missing=await handle(req({jsonrpc:"2.0",id:21,method:"ping"},{"MCP-Protocol-Version":""}),identity);
 assert.equal(missing.status,400);
 const unsupported=await handle(req({jsonrpc:"2.0",id:22,method:"ping"},{"MCP-Protocol-Version":"2099-01-01"}),identity);
 assert.equal(unsupported.status,400);
 const valid=await handle(req({jsonrpc:"2.0",id:23,method:"ping"}),identity);
 assert.equal(valid.headers.get("MCP-Protocol-Version"),"2025-06-18");
});
test("initialize notifications are rejected because initialize requires a request ID", async () => {
 const handle=createMcpHandler();
 const response=await handle(req({jsonrpc:"2.0",method:"initialize",params:{protocolVersion:"2025-06-18"}}),identity);
 assert.equal(response.status,400);
});


test("MCP rejects media types explicitly assigned zero quality", async () => {
 const handle=createMcpHandler();
 const eventStreamExcluded=await handle(req({jsonrpc:"2.0",id:30,method:"ping"},{accept:"application/json, text/event-stream;q=0"}),identity);
 assert.equal(eventStreamExcluded.status,406);
 const jsonExcluded=await handle(req({jsonrpc:"2.0",id:31,method:"ping"},{accept:"application/json;q=0, text/event-stream"}),identity);
 assert.equal(jsonExcluded.status,406);
});

 
test("API-key lifecycle tools enforce key scopes and preserve actor identity", async () => {
 const seen=[];
 const handle=createMcpHandler({services:{
  createApiKey:async(auth,args)=>{seen.push({kind:"create",auth,args});return {id:"key-new",key:"a2a_live_one_time",scopes:args.scopes};},
  revokeApiKey:async(auth,args)=>{seen.push({kind:"revoke",auth,args});return {status:"revoked"};},
  revokeApiKeys:async(auth,args)=>{seen.push({kind:"batch",auth,args});return {revokedCount:args.keyIds.length};},
 }});
 const scoped={tenantId:"tenant-30",keyId:"actor-key-1",scopes:["keys:write","keys:admin"]};
 const created=await handle(req({jsonrpc:"2.0",id:210,method:"tools/call",params:{name:"api_keys.create",arguments:{label:"CI key",scopes:["usage:read"],expiresAt:2000000000}}}),scoped);
 assert.equal((await created.json()).result.structuredContent.key,"a2a_live_one_time");
 const revoked=await handle(req({jsonrpc:"2.0",id:211,method:"tools/call",params:{name:"api_keys.revoke",arguments:{keyId:"key-2",reasonCode:"compromised"}}}),scoped);
 assert.equal((await revoked.json()).result.structuredContent.status,"revoked");
 const batch=await handle(req({jsonrpc:"2.0",id:212,method:"tools/call",params:{name:"api_keys.revoke_batch",arguments:{keyIds:["key-3","key-4"]}}}),scoped);
 assert.equal((await batch.json()).result.structuredContent.revokedCount,2);
 assert.deepEqual(seen.map(x=>x.auth.keyId),["actor-key-1","actor-key-1","actor-key-1"]);
});

test("API-key lifecycle rejects malformed arrays and denies scopes before service invocation", async () => {
 let called=false;
 const handle=createMcpHandler({services:{createApiKey:async()=>{called=true;},revokeApiKey:async()=>{called=true;},revokeApiKeys:async()=>{called=true;}}});
 const invalid=await handle(req({jsonrpc:"2.0",id:213,method:"tools/call",params:{name:"api_keys.revoke_batch",arguments:{keyIds:["key-1","key-1"]}}}),{tenantId:"tenant-1",scopes:["keys:admin"]});
 assert.equal((await invalid.json()).error.code,-32602);
 const denied=await handle(req({jsonrpc:"2.0",id:214,method:"tools/call",params:{name:"api_keys.revoke",arguments:{keyId:"key-1"}}}),{tenantId:"tenant-1",scopes:["keys:read"]});
 assert.equal((await denied.json()).result.isError,true);
 assert.equal(called,false);
});


test("API-key usage events MCP requires usage:read and Worker service enforces keys:read", async () => {
 const seen=[];
 const handle=createMcpHandler({services:{listApiKeyUsageEvents:async(auth,args)=>{seen.push({auth,args});return {items:[{id:"evt-1",eventType:"task.completed",units:2}],nextCursor:null,period:{since:100,until:200}};}}});
 const scoped={tenantId:"tenant-key-events",scopes:["usage:read","keys:read"]};
 const ok=await handle(req({jsonrpc:"2.0",id:321,method:"tools/call",params:{name:"api_keys.usage_events.list",arguments:{apiKeyId:"key-1",since:100,until:200,limit:10}}}),scoped);
 assert.equal((await ok.json()).result.structuredContent.items[0].id,"evt-1");
 assert.equal(seen[0].auth.tenantId,"tenant-key-events");
 assert.equal(seen.length,1);
});
test("API-key usage events MCP rejects tenant overrides and invalid cursors/limits", async () => {
 let called=false;
 const handle=createMcpHandler({services:{listApiKeyUsageEvents:async()=>{called=true;return {};}}});
 const scoped={tenantId:"tenant-key-events",scopes:["usage:read","keys:read"]};
 const extra=await handle(req({jsonrpc:"2.0",id:323,method:"tools/call",params:{name:"api_keys.usage_events.list",arguments:{apiKeyId:"key-1",tenantId:"tenant-other"}}}),scoped);
 assert.equal((await extra.json()).error.code,-32602);
 const invalid=await handle(req({jsonrpc:"2.0",id:324,method:"tools/call",params:{name:"api_keys.usage_events.list",arguments:{apiKeyId:"key-1",limit:101}}}),scoped);
 assert.equal((await invalid.json()).error.code,-32602);
 assert.equal(called,false);
});


test("API-key usage event detail MCP tool passes tenant-scoped identifiers to service", async () => {
 let seen;
 const handle=createMcpHandler({services:{getApiKeyUsageEvent:async(auth,args)=>{seen={auth,args};return {id:"evt-1",eventType:"task.completed",units:4,agentId:"agent-1",occurredAt:123};}}});
 const response=await handle(req({jsonrpc:"2.0",id:330,method:"tools/call",params:{name:"api_keys.usage_events.get",arguments:{apiKeyId:"key-1",eventId:"evt-1"}}}),{tenantId:"tenant-usage",scopes:["usage:read","keys:read"]});
 const result=(await response.json()).result.structuredContent;
 assert.equal(seen.auth.tenantId,"tenant-usage");
 assert.deepEqual(seen.args,{apiKeyId:"key-1",eventId:"evt-1"});
 assert.equal(result.id,"evt-1");
});

test("API-key usage event detail MCP requires usage:read and rejects caller tenant overrides", async () => {
 let called=false;
 const handle=createMcpHandler({services:{getApiKeyUsageEvent:async()=>{called=true;return {};}}});
 const denied=await handle(req({jsonrpc:"2.0",id:331,method:"tools/call",params:{name:"api_keys.usage_events.get",arguments:{apiKeyId:"key-1",eventId:"evt-1"}}}),{tenantId:"tenant-usage",scopes:["keys:read"]});
 assert.equal((await denied.json()).result.isError,true);
 const invalid=await handle(req({jsonrpc:"2.0",id:332,method:"tools/call",params:{name:"api_keys.usage_events.get",arguments:{apiKeyId:"key-1",eventId:"evt-1",tenantId:"tenant-other"}}}),{tenantId:"tenant-usage",scopes:["usage:read","keys:read"]});
 assert.equal((await invalid.json()).error.code,-32602);
 assert.equal(called,false);
});


test("agents.usage_events.get passes tenant, Agent and event identifiers", async () => {
 let seen;
 const handle=createMcpHandler({services:{getAgentUsageEvent:async(auth,args)=>{seen={auth,args};return {id:"usage-1",agentId:"agent-1",eventType:"task.completed"};}}});
 const response=await handle(req({jsonrpc:"2.0",id:480,method:"tools/call",params:{name:"agents.usage_events.get",arguments:{agentId:"agent-1",eventId:"usage-1"}}}),{tenantId:"tenant-agent",scopes:["usage:read","agents:read"]});
 const result=(await response.json()).result.structuredContent;
 assert.equal(seen.auth.tenantId,"tenant-agent");
 assert.deepEqual(seen.args,{agentId:"agent-1",eventId:"usage-1"});
 assert.equal(result.id,"usage-1");
});

test("agents.usage_events.get requires usage:read and rejects tenant overrides", async () => {
 let called=false;
 const handle=createMcpHandler({services:{getAgentUsageEvent:async()=>{called=true;return {};}}});
 const denied=await handle(req({jsonrpc:"2.0",id:481,method:"tools/call",params:{name:"agents.usage_events.get",arguments:{agentId:"agent-1",eventId:"usage-1"}}}),{tenantId:"tenant-agent",scopes:["agents:read"]});
 assert.equal((await denied.json()).result.isError,true);
 const invalid=await handle(req({jsonrpc:"2.0",id:482,method:"tools/call",params:{name:"agents.usage_events.get",arguments:{agentId:"agent-1",eventId:"usage-1",tenantId:"tenant-other"}}}),{tenantId:"tenant-agent",scopes:["usage:read","agents:read"]});
 assert.equal((await invalid.json()).error.code,-32602);
 assert.equal(called,false);
});

test("Agent registry analytics tools require agents:read and reject caller tenant fields", async()=>{
 const handle=createMcpHandler({services:{
  getAgentRegistryStatusSummary:async(auth)=>({tenantId:auth.tenantId}),
  getAgentRegistryCreatedDaily:async(auth,args)=>({tenantId:auth.tenantId,args}),
  getAgentRegistryActivityDaily:async(auth,args)=>({tenantId:auth.tenantId,args}),
 }});
 const listed=await (await handle(req({jsonrpc:"2.0",id:601,method:"tools/list"}),{tenantId:"tenant-9",scopes:["agents:read"]})).json();
 for(const name of ["agents.registry.status_summary","agents.registry.created_daily","agents.registry.activity_daily"]) assert.ok(listed.result.tools.some(t=>t.name===name));
 const allowed=await (await handle(req({jsonrpc:"2.0",id:602,method:"tools/call",params:{name:"agents.registry.created_daily",arguments:{since:10,until:20}}}),{tenantId:"tenant-9",scopes:["agents:read"]})).json();
 assert.equal(allowed.result.structuredContent.tenantId,"tenant-9");
 const denied=await (await handle(req({jsonrpc:"2.0",id:603,method:"tools/call",params:{name:"agents.registry.status_summary",arguments:{}}}),{tenantId:"tenant-9",scopes:["messages:read"]})).json();
 assert.equal(denied.result.isError,true);
 const extra=await (await handle(req({jsonrpc:"2.0",id:604,method:"tools/call",params:{name:"agents.registry.activity_daily",arguments:{since:10,until:20,tenantId:"tenant-evil"}}}),{tenantId:"tenant-9",scopes:["agents:read"]})).json();
 assert.equal(extra.error.code,-32602);
});
