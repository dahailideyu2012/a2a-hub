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

 
test("usage event and daily analytics tools validate filters and preserve tenant identity", async () => {
 const seen=[];
 const handle=createMcpHandler({services:{
  listUsageEvents:async(auth,args)=>{seen.push({kind:"events",auth,args});return {items:[],nextCursor:null};},
  getUsageDailySeries:async(auth,args)=>{seen.push({kind:"daily",auth,args});return {days:[]};},
 }});
 const scoped={tenantId:"tenant-20",scopes:["usage:read"]};
 const events=await handle(req({jsonrpc:"2.0",id:190,method:"tools/call",params:{name:"usage.events.list",arguments:{since:100,until:200,limit:25,after:"event-1",eventType:"task.submitted"}}}),scoped);
 assert.deepEqual((await events.json()).result.structuredContent,{items:[],nextCursor:null});
 const daily=await handle(req({jsonrpc:"2.0",id:191,method:"tools/call",params:{name:"usage.daily.series",arguments:{since:100,until:200,eventType:"task.submitted"}}}),scoped);
 assert.deepEqual((await daily.json()).result.structuredContent,{days:[]});
 assert.deepEqual(seen.map(x=>x.auth.tenantId),["tenant-20","tenant-20"]);
 assert.deepEqual(seen[0].args,{since:100,until:200,limit:25,after:"event-1",eventType:"task.submitted"});
 assert.deepEqual(seen[1].args,{since:100,until:200,eventType:"task.submitted"});
});

test("usage analytics rejects invalid integer bounds and enforces usage:read before service invocation", async () => {
 let called=false;
 const handle=createMcpHandler({services:{listUsageEvents:async()=>{called=true;return {};},getUsageDailySeries:async()=>{called=true;return {};}}});
 const invalid=await handle(req({jsonrpc:"2.0",id:192,method:"tools/call",params:{name:"usage.events.list",arguments:{limit:0}}}),{tenantId:"tenant-1",scopes:["usage:read"]});
 assert.equal((await invalid.json()).error.code,-32602);
 const denied=await handle(req({jsonrpc:"2.0",id:193,method:"tools/call",params:{name:"usage.daily.series",arguments:{}}}),{tenantId:"tenant-1",scopes:[]});
 assert.equal((await denied.json()).result.isError,true);
 assert.equal(called,false);
});


test("billing lifecycle MCP tools preserve tenant scope and dispatch only bounded safe arguments", async () => {
  const seen = [];
  const handle = createMcpHandler({ services: {
    listSubscriptionEvents: async (auth, args) => { seen.push({kind:"events",auth,args}); return {items:[],nextCursor:null}; },
    scheduleSubscriptionCancellation: async (auth, args) => { seen.push({kind:"cancel",auth,args}); return {scheduled:true,replayed:false}; },
    listBillingProviderEvents: async (auth, args) => { seen.push({kind:"provider-events",auth,args}); return {items:[],nextCursor:null}; },
  }});
  const billingIdentity = {tenantId:"tenant-billing",scopes:["billing:read","billing:write"]};
  const calls = [
    ["billing.subscription.events.list",{since:100,until:200,limit:25,subscriptionId:"sub-1"}],
    ["billing.subscriptions.cancel",{subscriptionId:"sub-1",idempotencyKey:"cancel-once"}],
    ["billing.provider.events.list",{limit:20,status:"applied",type:"invoice.paid"}],
  ];
  for (let i=0;i<calls.length;i++) {
    const response = await handle(req({jsonrpc:"2.0",id:300+i,method:"tools/call",params:{name:calls[i][0],arguments:calls[i][1]}}),billingIdentity);
    assert.equal((await response.json()).result.isError,false);
  }
  assert.deepEqual(seen.map(x=>x.auth.tenantId),["tenant-billing","tenant-billing","tenant-billing"]);
  assert.deepEqual(seen.map(x=>x.args),calls.map(x=>x[1]));
});

test("billing lifecycle MCP tools enforce scopes and reject malformed or caller-supplied tenant arguments", async () => {
  let called = false;
  const handle = createMcpHandler({services:{
    listSubscriptionEvents:async()=>{called=true;return {};},
    scheduleSubscriptionCancellation:async()=>{called=true;return {};},
    listBillingProviderEvents:async()=>{called=true;return {};},
  }});
  const denied = await handle(req({jsonrpc:"2.0",id:310,method:"tools/call",params:{name:"billing.subscriptions.cancel",arguments:{subscriptionId:"sub-1",idempotencyKey:"once"}}}),{tenantId:"tenant-1",scopes:["billing:read"]});
  assert.equal((await denied.json()).result.isError,true);
  const extra = await handle(req({jsonrpc:"2.0",id:311,method:"tools/call",params:{name:"billing.subscription.events.list",arguments:{tenantId:"tenant-2"}}}),{tenantId:"tenant-1",scopes:["billing:read"]});
  assert.equal((await extra.json()).error.code,-32602);
  const invalid = await handle(req({jsonrpc:"2.0",id:312,method:"tools/call",params:{name:"billing.provider.events.list",arguments:{limit:101}}}),{tenantId:"tenant-1",scopes:["billing:read"]});
  assert.equal((await invalid.json()).error.code,-32602);
  assert.equal(called,false);
});


test("billing invoice MCP tools preserve authenticated tenant scope and bounded arguments", async () => {
  const seen = [];
  const handle = createMcpHandler({ services: {
    listBillingInvoices: async (auth, args) => { seen.push({kind:"list",auth,args}); return {items:[{id:"inv-1"}],nextCursor:null}; },
    getBillingInvoice: async (auth, args) => { seen.push({kind:"get",auth,args}); return {id:"inv-1",status:"paid"}; },
    getBillingInvoiceSummary: async (auth) => { seen.push({kind:"summary",auth}); return {groups:[{currency:"USD",status:"paid",invoiceCount:1,amountDue:100,amountPaid:100}]}; },
  }});
  const billingIdentity = {tenantId:"tenant-invoices",scopes:["billing:read"]};
  const calls = [
    ["billing.invoices.list",{limit:25,status:"paid",subscriptionId:"sub-1",provider:"stripe",since:100,until:200,after:"inv-cursor"}],
    ["billing.invoices.get",{invoiceId:"inv-1"}],
    ["billing.invoices.summary",{}],
  ];
  const responses = [];
  for (let i=0;i<calls.length;i++) {
    const response = await handle(req({jsonrpc:"2.0",id:400+i,method:"tools/call",params:{name:calls[i][0],arguments:calls[i][1]}}),billingIdentity);
    responses.push(await response.json());
  }
  assert.equal(responses[0].result.structuredContent.items[0].id,"inv-1");
  assert.equal(responses[1].result.structuredContent.status,"paid");
  assert.equal(responses[2].result.structuredContent.groups[0].invoiceCount,1);
  assert.deepEqual(seen.map(x=>x.auth.tenantId),["tenant-invoices","tenant-invoices","tenant-invoices"]);
  assert.deepEqual(seen[0].args,calls[0][1]);
  assert.deepEqual(seen[1].args,calls[1][1]);
});

test("billing invoice MCP tools enforce billing:read before service invocation and reject invalid arguments", async () => {
  let called = false;
  const handle = createMcpHandler({services:{
    listBillingInvoices:async()=>{called=true;return {};},
    getBillingInvoice:async()=>{called=true;return {};},
    getBillingInvoiceSummary:async()=>{called=true;return {};},
  }});
  const denied = await handle(req({jsonrpc:"2.0",id:410,method:"tools/call",params:{name:"billing.invoices.summary",arguments:{}}}),{tenantId:"tenant-1",scopes:[]});
  assert.equal((await denied.json()).result.isError,true);
  const extra = await handle(req({jsonrpc:"2.0",id:411,method:"tools/call",params:{name:"billing.invoices.get",arguments:{invoiceId:"inv-1",tenantId:"tenant-2"}}}),{tenantId:"tenant-1",scopes:["billing:read"]});
  assert.equal((await extra.json()).error.code,-32602);
  const invalid = await handle(req({jsonrpc:"2.0",id:412,method:"tools/call",params:{name:"billing.invoices.list",arguments:{limit:101}}}),{tenantId:"tenant-1",scopes:["billing:read"]});
  assert.equal((await invalid.json()).error.code,-32602);
  assert.equal(called,false);
});
