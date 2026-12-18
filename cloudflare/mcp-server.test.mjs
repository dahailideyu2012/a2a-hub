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


test("API-key rotation MCP returns a replacement secret once and preserves authenticated actor", async () => {
 const seen=[];
 const handle=createMcpHandler({services:{rotateApiKey:async(auth,args)=>{seen.push({auth,args});return {id:"key-new",key:"a2a_live_one_time_secret",prefix:"a2a_live_one",rotatedAt:200,previousKeyRevoked:true};}}});
 const scoped={tenantId:"tenant-rotate",keyId:"actor-key",scopes:["keys:write"]};
 const response=await handle(req({jsonrpc:"2.0",id:340,method:"tools/call",params:{name:"api_keys.rotate",arguments:{keyId:"key-old"}}}),scoped);
 const result=(await response.json()).result.structuredContent;
 assert.equal(result.key,"a2a_live_one_time_secret");
 assert.equal(seen[0].auth.tenantId,"tenant-rotate");
 assert.equal(seen[0].auth.keyId,"actor-key");
 assert.deepEqual(seen[0].args,{keyId:"key-old"});
});
test("API-key rotation MCP requires keys:write and validates grace period and scope array", async () => {
 let called=false;
 const handle=createMcpHandler({services:{rotateApiKey:async()=>{called=true;return {};}}});
 const denied=await handle(req({jsonrpc:"2.0",id:341,method:"tools/call",params:{name:"api_keys.rotate",arguments:{keyId:"key-1"}}}),{tenantId:"tenant-1",scopes:["keys:read"]});
 assert.equal((await denied.json()).result.isError,true);
 const invalid=await handle(req({jsonrpc:"2.0",id:342,method:"tools/call",params:{name:"api_keys.rotate",arguments:{keyId:"key-1",gracePeriodSeconds:3601}}}),{tenantId:"tenant-1",scopes:["keys:write"]});
 assert.equal((await invalid.json()).error.code,-32602);
 const extra=await handle(req({jsonrpc:"2.0",id:343,method:"tools/call",params:{name:"api_keys.rotate",arguments:{keyId:"key-1",tenantId:"tenant-2"}}}),{tenantId:"tenant-1",scopes:["keys:write"]});
 assert.equal((await extra.json()).error.code,-32602);
 assert.equal(called,false);
});


test("API-key detail MCP tool passes authenticated tenant and returns safe metadata", async () => {
 let seen;
 const handle=createMcpHandler({services:{getApiKey:async(auth,args)=>{seen={auth,args};return {id:"key-1",label:"automation",prefix:"a2a_live_prefix",scopes:["usage:read"],status:"active"};}}});
 const scoped={tenantId:"tenant-key",keyId:"actor-key",scopes:["keys:read"]};
 const response=await handle(req({jsonrpc:"2.0",id:350,method:"tools/call",params:{name:"api_keys.get",arguments:{keyId:"key-1"}}}),scoped);
 const result=(await response.json()).result.structuredContent;
 assert.equal(seen.auth.tenantId,"tenant-key");
 assert.deepEqual(seen.args,{keyId:"key-1"});
 assert.equal(result.id,"key-1");
 assert.equal(result.key_hash,undefined);
});

test("API-key detail MCP tool enforces keys:read before service invocation", async () => {
 let called=false;
 const handle=createMcpHandler({services:{getApiKey:async()=>{called=true;return {};}}});
 const response=await handle(req({jsonrpc:"2.0",id:351,method:"tools/call",params:{name:"api_keys.get",arguments:{keyId:"key-1"}}}),{tenantId:"tenant-key",scopes:["keys:write"]});
 assert.equal((await response.json()).result.isError,true);
 assert.equal(called,false);
 const invalid=await handle(req({jsonrpc:"2.0",id:352,method:"tools/call",params:{name:"api_keys.get",arguments:{keyId:"key-1",tenantId:"tenant-other"}}}),{tenantId:"tenant-key",scopes:["keys:read"]});
 assert.equal((await invalid.json()).error.code,-32602);
 assert.equal(called,false);
});
