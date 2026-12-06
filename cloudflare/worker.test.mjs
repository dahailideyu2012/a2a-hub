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

test("POST proxy forwards streamed body with Node-compatible duplex", async (t) => {
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (request) => {
    captured = request;
    return new Response("accepted", { status: 202 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  const request = new Request("https://edge.example/v1/messages", {
    method: "POST", headers: { "content-type": "application/json" }, body: '{"hello":"world"}',
  });
  const response = await worker.fetch(request, { HUB_ORIGIN: "https://origin.example/base" });
  assert.equal(response.status, 202);
  assert.equal(captured.url, "https://origin.example/base/v1/messages");
  assert.equal(await captured.text(), '{"hello":"world"}');
});
test("client supplied forwarded headers are discarded and trusted edge IP is used", async (t) => {
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (request) => { captured = request; return new Response("ok"); };
  t.after(() => { globalThis.fetch = originalFetch; });
  const request = new Request("https://edge.example/api", {
    headers: { "x-forwarded-for": "203.0.113.99", "x-forwarded-host": "attacker.invalid", "cf-connecting-ip": "198.51.100.10" },
  });
  await worker.fetch(request, { HUB_ORIGIN: "https://origin.example" });
  assert.equal(captured.headers.get("x-forwarded-for"), "198.51.100.10");
  assert.equal(captured.headers.get("x-forwarded-host"), "edge.example");
});
