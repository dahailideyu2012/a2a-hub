import test from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";

test("edge health is available without an origin", async () => {
  const response = await worker.fetch(new Request("https://edge.example/edge-health"), {});
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "ok");
});

test("proxy fails closed when origin is missing", async () => {
  const response = await worker.fetch(new Request("https://edge.example/tasks"), {});
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "edge_origin_not_configured");
});

test("declared oversized bodies are rejected before proxying", async () => {
  const request = new Request("https://edge.example/tasks", {
    method: "POST",
    headers: { "content-length": "4096" },
    body: "x",
  });
  const response = await worker.fetch(request, {
    HUB_ORIGIN: "https://origin.example",
    MAX_REQUEST_BYTES: "1024",
  });
  assert.equal(response.status, 413);
});

test("proxy preserves path and query while stripping hop-by-hop headers", async (t) => {
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (request) => {
    captured = request;
    return new Response("ok", { status: 200, headers: { "x-powered-by": "origin" } });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const request = new Request("https://edge.example/api/tasks?limit=3", {
    headers: { connection: "keep-alive", "x-client": "test" },
  });
  const response = await worker.fetch(request, { HUB_ORIGIN: "https://origin.example" });

  assert.equal(response.status, 200);
  assert.equal(captured.url, "https://origin.example/api/tasks?limit=3");
  assert.equal(captured.headers.get("connection"), null);
  assert.equal(captured.headers.get("x-client"), "test");
  assert.ok(captured.headers.get("x-a2a-edge-request-id"));
  assert.equal(response.headers.get("x-powered-by"), null);
  assert.equal(response.headers.get("x-frame-options"), "DENY");
});

test("API routes are handled locally and fail closed instead of falling through to origin proxy", async () => {
  const response = await worker.fetch(new Request("https://edge.example/v1/agents"), {
    HUB_ORIGIN: "https://origin.example",
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "database_unavailable");
});

test("POST proxy forwards streaming request bodies with Node-compatible duplex", async (t) => {
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (request) => { captured = request; return new Response("ok"); };
  t.after(() => { globalThis.fetch = originalFetch; });
  const request = new Request("https://edge.example/api/messages", {method:"POST",body:"payload"});
  const response = await worker.fetch(request,{HUB_ORIGIN:"https://origin.example"});
  assert.equal(response.status,200);
  assert.equal(await captured.text(),"payload");
  assert.equal(captured.method,"POST");
});

test("task execution Queue consumer routes only the task queue to TASK_HANDLER", async () => {
 let acked=0;
 let captured;
 await worker.queue({queue:"a2a-hub-task-execution",messages:[{body:{taskId:"t1"},attempts:1,ack(){acked++;},retry(){}}]},{
  TASK_HANDLER:{async fetch(request){captured=request;return new Response("ok");}}
 });
 assert.equal(acked,1);
 assert.equal(new URL(captured.url).pathname,"/v1/internal/tasks/execute");
});


test("edge readiness reports every missing commercial runtime binding without exposing values", async () => {
  const response = await worker.fetch(new Request("https://edge.example/edge-ready"), {});
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.status, "not_ready");
  assert.deepEqual(body.checks, {
    d1: false,
    agentSessions: false,
    deliveryQueue: false,
    taskQueue: false,
    deliveryHandler: false,
    taskHandler: false,
  });
});

test("edge readiness succeeds only when all D1, DO, Queue and handler bindings are present", async () => {
  const env = {
    A2A_HUB_DB: { prepare() {}, batch() {} },
    AGENT_SESSIONS: { idFromName() {}, get() {} },
    DELIVERY_QUEUE: { send() {} },
    TASK_QUEUE: { send() {} },
    DELIVERY_HANDLER: { fetch() {} },
    TASK_HANDLER: { fetch() {} },
  };
  const response = await worker.fetch(new Request("https://edge.example/edge-ready"), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, "ready");
  assert.equal(Object.values(body.checks).every(Boolean), true);
});

test("liveness remains available when readiness dependencies are missing", async () => {
  const response = await worker.fetch(new Request("https://edge.example/edge-health"), {});
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "ok");
});


test("scheduled tick runs the unified scheduler maintenance against the existing D1 binding", async () => {
  const calls = [];
  const waits = [];
  const db = {
    prepare(sql) {
      return { async all() { return { results: [] }; }, bind(...args) {
        calls.push({ sql, args });
        return { async run() { return { meta: { changes: 0 } }; }, async all() { return { results: [] }; } };
      }};
    },
  };
  await worker.scheduled({ scheduledTime: 1 }, { A2A_HUB_DB: db }, {
    waitUntil(promise) { waits.push(promise); },
  });
  await Promise.all(waits);
  assert.ok(calls.some((call) => call.sql.includes("automation_tasks") && call.sql.includes("lease_expires_at")));
  assert.ok(calls.some((call) => call.sql.includes("dependency_keys_json")));
});
