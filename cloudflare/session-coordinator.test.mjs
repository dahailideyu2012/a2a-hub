import test from "node:test";
import assert from "node:assert/strict";
import { AgentSessionCoordinator } from "./session-coordinator.js";

function stateMock(name = "session:tenant-1:s1") {
  const data = new Map();
  return { id: { name }, storage: {
    async get(key) { return data.get(key); },
    async transaction(callback) {
      return callback({
        async get(key) { return data.get(key); },
        async put(key, value) {
          if (typeof key === "object") for (const [k, v] of Object.entries(key)) data.set(k, v);
          else data.set(key, value);
        },
      });
    },
    async put(key, value) {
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

test("session id cannot be reopened and sequence cannot reset", async () => {
  const doObject = new AgentSessionCoordinator(stateMock(), {});
  const first = await doObject.fetch(req("/sessions/s1", "POST", { agentId: "agent-1" }));
  assert.equal(first.status, 201);
  await doObject.fetch(req("/sessions/s1/events", "POST", { eventId: "e1", type: "task.progress", payload: {} }));
  const second = await doObject.fetch(req("/sessions/s1", "POST", { agentId: "agent-1" }));
  assert.equal(second.status, 409);
  const feed = await (await doObject.fetch(req("/sessions/s1/events?after=0"))).json();
  assert.equal(feed.events.length, 1);
  assert.equal(feed.events[0].sequence, 1);
});
test("Durable Object name is bound to tenant and session path", async () => {
  const doObject = new AgentSessionCoordinator(stateMock("session:tenant-2:s1"), {});
  assert.equal((await doObject.fetch(req("/sessions/s1", "POST", { agentId: "agent-1" }))).status, 403);
});
