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


test("tasks.get and tasks.list require tasks:read and pass only authenticated tenant identity", async () => {
 let seen=[];
 const handle=createMcpHandler({services:{getTask:async(auth,args)=>{seen.push({kind:"get",auth,args});return {id:args.taskId};},listTasks:async(auth,args)=>{seen.push({kind:"list",auth,args});return {items:[],nextCursor:null};}}});
 const scoped={tenantId:"tenant-7",scopes:["tasks:read"]};
 const one=await handle(req({jsonrpc:"2.0",id:80,method:"tools/call",params:{name:"tasks.get",arguments:{taskId:"task-1"}}}),scoped);
 assert.equal((await one.json()).result.structuredContent.id,"task-1");
 const many=await handle(req({jsonrpc:"2.0",id:81,method:"tools/call",params:{name:"tasks.list",arguments:{contextId:"ctx-1",status:"working",after:"task-0"}}}),scoped);
 assert.deepEqual((await many.json()).result.structuredContent,{items:[],nextCursor:null});
 assert.equal(seen[0].auth.tenantId,"tenant-7");
 assert.deepEqual(seen[1].args,{contextId:"ctx-1",status:"working",after:"task-0"});
 const denied=await handle(req({jsonrpc:"2.0",id:82,method:"tools/call",params:{name:"tasks.list",arguments:{}}}),{tenantId:"tenant-7",scopes:[]});
 assert.equal((await denied.json()).result.isError,true);
});


test("tasks.get and tasks.list require tasks:read and pass authenticated tenant identity", async () => {
 let seen=[];
 const handle=createMcpHandler({services:{getTask:async(auth,args)=>{seen.push({kind:"get",auth,args});return {id:args.taskId};},listTasks:async(auth,args)=>{seen.push({kind:"list",auth,args});return {items:[],nextCursor:null};}}});
 const scoped={tenantId:"tenant-7",scopes:["tasks:read"]};
 const one=await handle(req({jsonrpc:"2.0",id:80,method:"tools/call",params:{name:"tasks.get",arguments:{taskId:"task-1"}}}),scoped);
 assert.equal((await one.json()).result.structuredContent.id,"task-1");
 const many=await handle(req({jsonrpc:"2.0",id:81,method:"tools/call",params:{name:"tasks.list",arguments:{contextId:"ctx-1",status:"working",after:"task-0"}}}),scoped);
 assert.deepEqual((await many.json()).result.structuredContent,{items:[],nextCursor:null});
 assert.equal(seen[0].auth.tenantId,"tenant-7");
 assert.deepEqual(seen[1].args,{contextId:"ctx-1",status:"working",after:"task-0"});
 const denied=await handle(req({jsonrpc:"2.0",id:82,method:"tools/call",params:{name:"tasks.list",arguments:{}}}),{tenantId:"tenant-7",scopes:[]});
 assert.equal((await denied.json()).result.isError,true);
});


test("tasks.cancel and messages.cancel require dedicated scopes and pass tenant-scoped IDs", async () => {
 let seen=[];
 const handle=createMcpHandler({services:{cancelTask:async(auth,args)=>{seen.push({kind:"task",auth,args});return true;},cancelMessage:async(auth,args)=>{seen.push({kind:"message",auth,args});return true;}}});
 const scoped={tenantId:"tenant-12",scopes:["tasks:cancel","messages:cancel"]};
 const task=await handle(req({jsonrpc:"2.0",id:150,method:"tools/call",params:{name:"tasks.cancel",arguments:{taskId:"task-12"}}}),scoped);
 assert.equal((await task.json()).result.structuredContent,true);
 const message=await handle(req({jsonrpc:"2.0",id:151,method:"tools/call",params:{name:"messages.cancel",arguments:{messageId:"message-12"}}}),scoped);
 assert.equal((await message.json()).result.structuredContent,true);
 assert.deepEqual(seen.map(x=>x.auth.tenantId),["tenant-12","tenant-12"]);
 assert.deepEqual(seen.map(x=>x.args),[{taskId:"task-12"},{messageId:"message-12"}]);
});

test("task and message cancellation scopes are checked before invoking services", async () => {
 let called=false;
 const handle=createMcpHandler({services:{cancelTask:async()=>{called=true;return true;},cancelMessage:async()=>{called=true;return true;}}});
 const task=await handle(req({jsonrpc:"2.0",id:152,method:"tools/call",params:{name:"tasks.cancel",arguments:{taskId:"task-1"}}}),{tenantId:"tenant-1",scopes:[]});
 const message=await handle(req({jsonrpc:"2.0",id:153,method:"tools/call",params:{name:"messages.cancel",arguments:{messageId:"message-1"}}}),{tenantId:"tenant-1",scopes:[]});
 assert.equal((await task.json()).result.isError,true);
 assert.equal((await message.json()).result.isError,true);
 assert.equal(called,false);
});
