import test from "node:test";
import assert from "node:assert/strict";
import { A2AHubClient, A2AHubError, DEFAULT_PROTOCOL_VERSION } from "../sdk/javascript/client.js";

const apiKey = "a2a_live_" + "A".repeat(43);
function client(fetchImpl) {
  return new A2AHubClient({ baseUrl: "https://api.example.test", apiKey, fetchImpl });
}

test("SDK sends bearer auth and JSON for message submission", async () => {
  let captured;
  const sdk = client(async (url, init) => {
    captured = { url: String(url), init };
    return new Response(JSON.stringify({ message: { id: "m1" }, replayed: false }), { status: 202 });
  });
  const result = await sdk.sendMessage({
    conversationId: "c1", senderAgentId: "a1", idempotencyKey: "req-1", payload: { text: "hello" },
  });
  assert.equal(result.message.id, "m1");
  assert.equal(captured.url, "https://api.example.test/v1/messages");
  assert.equal(captured.init.headers.get("authorization"), "Bearer " + apiKey);
  assert.equal(captured.init.headers.get("content-type"), "application/json");
  assert.equal(JSON.parse(captured.init.body).idempotencyKey, "req-1");
});

test("SDK requires idempotency keys before sending writes", async () => {
  let called = false;
  const sdk = client(async () => { called = true; return new Response("{}"); });
  assert.throws(() => sdk.sendMessage({ payload: {} }), /idempotencyKey/);
  assert.throws(() => sdk.submitTask({ task: {} }), /idempotencyKey/);
  assert.equal(called, false);
});

test("SDK encodes resource identifiers and exposes HTTP error metadata", async () => {
  let target;
  const sdk = client(async (url) => {
    target = String(url);
    return new Response(JSON.stringify({ error: "rate_limit_exceeded" }), {
      status: 429, headers: { "retry-after": "17", "content-type": "application/json" },
    });
  });
  await assert.rejects(() => sdk.getTask("task/with space"), (error) => {
    assert.ok(error instanceof A2AHubError);
    assert.equal(error.status, 429);
    assert.equal(error.code, "rate_limit_exceeded");
    assert.equal(error.retryAfter, "17");
    return true;
  });
  assert.equal(target, "https://api.example.test/v1/a2a/tasks/task%2Fwith%20space");
});

test("MCP helper sends Streamable HTTP negotiation headers and JSON-RPC envelope", async () => {
  let captured;
  const sdk = client(async (url, init) => {
    captured = { url: String(url), init };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: "initialize", result: { protocolVersion: DEFAULT_PROTOCOL_VERSION } }), {
      status: 200, headers: { "content-type": "application/json", "MCP-Protocol-Version": DEFAULT_PROTOCOL_VERSION },
    });
  });
  const result = await sdk.initializeMcp();
  assert.equal(result.result.protocolVersion, DEFAULT_PROTOCOL_VERSION);
  assert.equal(captured.url, "https://api.example.test/mcp");
  assert.equal(captured.init.headers.get("accept"), "application/json, text/event-stream");
  assert.equal(captured.init.headers.get("mcp-protocol-version"), DEFAULT_PROTOCOL_VERSION);
  assert.equal(JSON.parse(captured.init.body).method, "initialize");
});

test("SDK rejects insecure origins and malformed API keys", () => {
  assert.throws(() => new A2AHubClient({ baseUrl: "http://api.example.test", apiKey }), /HTTPS/);
  assert.throws(() => new A2AHubClient({ baseUrl: "https://api.example.test", apiKey: "not-a-key" }), /apiKey/);
});

test("SDK never forwards bearer credentials to a different origin", async () => {
  let called = false;
  const sdk = client(async () => { called = true; return new Response("{}"); });
  await assert.rejects(() => sdk.request("https://attacker.example/collect"), /configured origin/);
  assert.equal(called, false);
});


test("SDK rejects baseUrl credentials, query strings, fragments and path prefixes", () => {
  for (const baseUrl of [
    "https://user:pass@api.example.test",
    "https://api.example.test?tenant=other",
    "https://api.example.test#fragment",
    "https://api.example.test/hub",
  ]) {
    assert.throws(() => new A2AHubClient({ baseUrl, apiKey }), /baseUrl/);
  }
});
