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

test("agents.get passes authenticated tenant identity and returns one structured Agent", async () => {
 let seen;
 const handle=createMcpHandler({services:{getAgent:async(auth,args)=>{seen={auth,args};return {id:"agent-1",tenantId:auth.tenantId,name:"Worker",status:"active"};}}});
 const body=await (await handle(req({jsonrpc:"2.0",id:"agent-get",method:"tools/call",params:{name:"agents.get",arguments:{agentId:"agent-1"}}}),identity)).json();
 assert.deepEqual(seen,{auth:{tenantId:"tenant-1",scopes:identity.scopes},args:{agentId:"agent-1"}});
 assert.equal(body.result.structuredContent.id,"agent-1");
});

test("agents.get enforces agents:read and strict required/extra arguments before service invocation", async () => {
 let called=false;
 const handle=createMcpHandler({services:{getAgent:async()=>{called=true;return {id:"agent-1"};}}});
 const denied=await handle(req({jsonrpc:"2.0",id:40,method:"tools/call",params:{name:"agents.get",arguments:{agentId:"agent-1"}}}),{tenantId:"tenant-1",scopes:[]});
 assert.equal((await denied.json()).result.isError,true);
 const missing=await handle(req({jsonrpc:"2.0",id:41,method:"tools/call",params:{name:"agents.get",arguments:{}}}),identity);
 assert.equal((await missing.json()).error.code,-32602);
 const extra=await handle(req({jsonrpc:"2.0",id:42,method:"tools/call",params:{name:"agents.get",arguments:{agentId:"agent-1",tenantId:"tenant-2"}}}),identity);
 assert.equal((await extra.json()).error.code,-32602);
 assert.equal(called,false);
});

 
test("agents.register, heartbeat and disable require agents:write and pass authenticated tenant identity", async () => {
 const seen=[];
 const handle=createMcpHandler({services:{
  registerAgent:async(auth,args)=>{seen.push({kind:"register",auth,args});return {id:"agent-new",tenantId:auth.tenantId,status:"pending"};},
  heartbeatAgent:async(auth,args)=>{seen.push({kind:"heartbeat",auth,args});return true;},
  disableAgent:async(auth,args)=>{seen.push({kind:"disable",auth,args});return true;},
 }});
 const scoped={tenantId:"tenant-15",scopes:["agents:write"]};
 const registration={externalId:"worker-15",name:"Worker 15",protocol:"a2a",endpoint:"https://agent.example.com/a2a",capabilities:{vision:true}};
 const registered=await handle(req({jsonrpc:"2.0",id:170,method:"tools/call",params:{name:"agents.register",arguments:registration}}),scoped);
 assert.equal((await registered.json()).result.structuredContent.tenantId,"tenant-15");
 const heartbeat=await handle(req({jsonrpc:"2.0",id:171,method:"tools/call",params:{name:"agents.heartbeat",arguments:{agentId:"agent-15"}}}),scoped);
 assert.equal((await heartbeat.json()).result.structuredContent,true);
 const disabled=await handle(req({jsonrpc:"2.0",id:172,method:"tools/call",params:{name:"agents.disable",arguments:{agentId:"agent-15"}}}),scoped);
 assert.equal((await disabled.json()).result.structuredContent,true);
 assert.deepEqual(seen.map(x=>x.auth.tenantId),["tenant-15","tenant-15","tenant-15"]);
 assert.deepEqual(seen.map(x=>x.kind),["register","heartbeat","disable"]);
});

test("Agent lifecycle tools deny callers without agents:write before service invocation", async () => {
 let called=false;
 const handle=createMcpHandler({services:{registerAgent:async()=>{called=true;},heartbeatAgent:async()=>{called=true;},disableAgent:async()=>{called=true;}}});
 const denied=await Promise.all([
  handle(req({jsonrpc:"2.0",id:173,method:"tools/call",params:{name:"agents.register",arguments:{externalId:"w",name:"Worker",protocol:"a2a"}}}),{tenantId:"tenant-1",scopes:[]}),
  handle(req({jsonrpc:"2.0",id:174,method:"tools/call",params:{name:"agents.heartbeat",arguments:{agentId:"agent-1"}}}),{tenantId:"tenant-1",scopes:[]}),
  handle(req({jsonrpc:"2.0",id:175,method:"tools/call",params:{name:"agents.disable",arguments:{agentId:"agent-1"}}}),{tenantId:"tenant-1",scopes:[]}),
 ]);
 for(const response of denied)assert.equal((await response.json()).result.isError,true);
 assert.equal(called,false);
});

test("Agent usage summary and event list require both usage and Agent read scopes", async () => {
 const seen=[];
 const handle=createMcpHandler({services:{
  getAgentUsageSummary:async(auth,args)=>{seen.push({kind:"summary",auth,args});return {agent:{id:args.agentId},usage:{eventCount:3,units:9}};},
  listAgentUsageEvents:async(auth,args)=>{seen.push({kind:"events",auth,args});return {items:[],nextCursor:null};},
 }});
 const scoped={tenantId:"tenant-12",scopes:["usage:read","agents:read"]};
 const summary=await handle(req({jsonrpc:"2.0",id:240,method:"tools/call",params:{name:"agents.usage_summary",arguments:{agentId:"agent-1",since:100,until:200}}}),scoped);
 assert.equal((await summary.json()).result.structuredContent.usage.units,9);
 const events=await handle(req({jsonrpc:"2.0",id:241,method:"tools/call",params:{name:"agents.usage_events.list",arguments:{agentId:"agent-1",limit:10,after:"evt-1"}}}),scoped);
 assert.deepEqual((await events.json()).result.structuredContent,{items:[],nextCursor:null});
 assert.equal(seen.length,2);
 assert.ok(seen.every(item=>item.auth.tenantId==="tenant-12"));
 assert.equal(seen[1].args.after,"evt-1");
});
test("Agent usage read tools reject caller tenant overrides and invalid pagination", async () => {
 let called=false;
 const handle=createMcpHandler({services:{getAgentUsageSummary:async()=>{called=true;},listAgentUsageEvents:async()=>{called=true;}}});
 const scoped={tenantId:"tenant-12",scopes:["usage:read","agents:read"]};
 const extra=await handle(req({jsonrpc:"2.0",id:242,method:"tools/call",params:{name:"agents.usage_summary",arguments:{agentId:"agent-1",tenantId:"tenant-other"}}}),scoped);
 assert.equal((await extra.json()).error.code,-32602);
 const invalid=await handle(req({jsonrpc:"2.0",id:243,method:"tools/call",params:{name:"agents.usage_events.list",arguments:{agentId:"agent-1",limit:101}}}),scoped);
 assert.equal((await invalid.json()).error.code,-32602);
 assert.equal(called,false);
});
