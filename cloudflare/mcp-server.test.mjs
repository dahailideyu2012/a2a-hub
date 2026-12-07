import test from "node:test";
import assert from "node:assert/strict";
import { createMcpHandler, TOOL_DEFINITIONS } from "./mcp-server.js";

const identity = { tenantId: "tenant-1", scopes: ["agents:read", "messages:send", "tasks:write", "tasks:read", "tasks:cancel", "usage:read"] };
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


test("task lifecycle tools are advertised with read/write/cancel scopes", async () => {
 const names = TOOL_DEFINITIONS.map((tool) => tool.name);
 assert.ok(names.includes("tasks.get"));
 assert.ok(names.includes("tasks.list"));
 assert.ok(names.includes("tasks.cancel"));
 assert.equal(TOOL_DEFINITIONS.find((tool) => tool.name === "tasks.get").scope, "tasks:read");
 assert.equal(TOOL_DEFINITIONS.find((tool) => tool.name === "tasks.list").scope, "tasks:read");
 assert.equal(TOOL_DEFINITIONS.find((tool) => tool.name === "tasks.cancel").scope, "tasks:cancel");
});

test("tasks.get and tasks.list pass only authenticated tenant identity to their services", async () => {
 const calls = [];
 const handle = createMcpHandler({ services: {
   getTask: async (auth, args) => { calls.push({name:"get",auth,args}); return {id:args.taskId,status:"completed"}; },
   listTasks: async (auth, args) => { calls.push({name:"list",auth,args}); return {items:[],nextCursor:null}; },
 }});
 const getBody = await (await handle(req({jsonrpc:"2.0",id:40,method:"tools/call",params:{name:"tasks.get",arguments:{taskId:"task-1"}}}),identity)).json();
 const listBody = await (await handle(req({jsonrpc:"2.0",id:41,method:"tools/call",params:{name:"tasks.list",arguments:{status:"working",limit:20}}}),identity)).json();
 assert.equal(getBody.result.structuredContent.status,"completed");
 assert.equal(calls[0].auth.tenantId,"tenant-1");
 assert.deepEqual(calls[0].args,{taskId:"task-1"});
 assert.deepEqual(calls[1].args,{status:"working",limit:20});
});

test("tasks.cancel requires tasks:cancel and never calls service without scope", async () => {
 let called = false;
 const handle = createMcpHandler({services:{cancelTask:async()=>{called=true;return true;}}});
 const denied = await handle(req({jsonrpc:"2.0",id:42,method:"tools/call",params:{name:"tasks.cancel",arguments:{taskId:"task-1"}}}),{tenantId:"tenant-1",scopes:["tasks:read"]});
 assert.equal((await denied.json()).result.isError,true);
 assert.equal(called,false);
 const allowed = await handle(req({jsonrpc:"2.0",id:43,method:"tools/call",params:{name:"tasks.cancel",arguments:{taskId:"task-1"}}}),{tenantId:"tenant-1",scopes:["tasks:cancel"]});
 assert.equal((await allowed.json()).result.structuredContent,true);
 assert.equal(called,true);
});

test("tasks.list rejects invalid status and unsafe limits before invoking service", async () => {
 let called = false;
 const handle = createMcpHandler({services:{listTasks:async()=>{called=true;return {};}}});
 for (const [id,args] of [[44,{status:"unknown"}],[45,{limit:101}],[46,{limit:1.5}]]) {
   const response = await handle(req({jsonrpc:"2.0",id,method:"tools/call",params:{name:"tasks.list",arguments:args}}),identity);
   assert.equal((await response.json()).error.code,-32602);
 }
 assert.equal(called,false);
});
