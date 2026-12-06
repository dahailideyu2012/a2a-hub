import test from "node:test";
import assert from "node:assert/strict";
import { AgentSessionCoordinator } from "./session-coordinator.js";

function stateMock() {
  const data = new Map();
  return { storage: {
    async get(key) { return data.get(key); },
    async transaction(callback) {\n      return callback({\n        async get(key) { return data.get(key); },\n        async put(key, value) {\n          if (typeof key === "object") for (const [k, v] of Object.entries(key)) data.set(k, v);\n          else data.set(key, value);\n        },\n      });\n    },\n    async put(key, value) {
      if (typeof key === "object") for (const [k, v] of Object.entries(key)) data.set(k, v);
      else data.set(key, value);
    },
    async list({ prefix = "", startAfter = "", limit = 100 } = {}) {
      const keys = [...data.keys()].filter((k) => k.startsWith(prefix) && k > startAfter).sort().slice(0, limit);
      return new Map(keys.map((k) => [k, data.get(k)]));
    },
  }};
}
function req(path, method = "GET", body) {
  return new Request("https://do.internal" + path, { method, headers: {
    "x-a2a-tenant-id": "tenant-1", "x-a2a-agent-id": "agent-1",
    ...(body === undefined ? {} : { "content-type": "application/json" }),
  }, body: body === undefined ? undefined : JSON.stringify(body) });
}
test("session lifecycle is persisted and tenant/agent bound", async () => {
  const doObject = new AgentSessionCoordinator(stateMock(), {});
  const opened = await doObject.fetch(req("/sessions/s1", "POST", { agentId: "agent-1" }));
  assert.equal(opened.status, 201);
  assert.equal((await doObject.fetch(req("/sessions/s1/heartbeat", "POST"))).status, 200);
  assert.equal((await doObject.fetch(req("/sessions/s1/close", "POST"))).status, 200);
  assert.equal((await doObject.fetch(req("/sessions/s1/events", "POST", { eventId: "e1", type: "task.progress", payload: {} }))).status, 409);
});
test("events are ordered, cursor-addressable and idempotent", async () => {
  const doObject = new AgentSessionCoordinator(stateMock(), {});
  await doObject.fetch(req("/sessions/s1", "POST", { agentId: "agent-1" }));
  const event = { eventId: "e1", type: "task.progress", payload: { percent: 10 } };
  const first = await doObject.fetch(req("/sessions/s1/events", "POST", event));
  const replay = await doObject.fetch(req("/sessions/s1/events", "POST", event));
  assert.equal(first.status, 201);
  assert.equal((await replay.json()).replayed, true);
  const feed = await doObject.fetch(req("/sessions/s1/events?after=0&limit=10"));
  const body = await feed.json();
  assert.equal(body.events.length, 1);
  assert.equal(body.events[0].sequence, 1);
});
test("rejects missing identity, malformed cursors and oversized event payloads", async () => {
  const doObject = new AgentSessionCoordinator(stateMock(), {});
  assert.equal((await doObject.fetch(new Request("https://do.internal/sessions/s1"))).status, 401);
  await doObject.fetch(req("/sessions/s1", "POST", { agentId: "agent-1" }));
  assert.equal((await doObject.fetch(req("/sessions/s1/events?after=-1"))).status, 400);
  assert.equal((await doObject.fetch(req("/sessions/s1/events", "POST", { eventId: "e2", type: "big", payload: { text: "x".repeat(17000) } }))).status, 413);
});
