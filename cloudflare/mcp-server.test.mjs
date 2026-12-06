import test from "node:test";
import assert from "node:assert/strict";
import { createMcpHandler, TOOL_DEFINITIONS } from "./mcp-server.js";

const identity = { tenantId: "tenant-1", scopes: ["agents:read", "messages:send", "tasks:write", "usage:read"] };
function req(body, headers = {}) {
 return new Request("https://hub/mcp", { method:"POST", headers:{"content-type":"application/json",...headers}, body:JSON.stringify(body) });
}
test("initialize negotiates a supported MCP protocol and advertises tools capability", async () => {
 const handle=createMcpHandler();
 const response=await handle(req({jsonrpc:"2.0",id:1,method:"initialize",params:{protocolVersion:"2025-06-18"}}),identity);
 const body=await response.json();
 assert.equal(body.result.protocolVersion,"2025-06-18");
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
 const large=await handle(new Request("https://hub/mcp",{method:"POST",headers:{"content-type":"application/json"},body:" ".repeat(131073)}),identity);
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
