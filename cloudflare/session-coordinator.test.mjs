import test from "node:test";
import assert from "node:assert/strict";
import { AgentSessionCoordinator } from "./session-coordinator.js";

function stateMock(name = "session:tenant-1:s1") {
  const data = new Map();
  const sockets = new Map();
  return { id: { name }, sockets,
    acceptWebSocket(socket, tags) { for (const tag of tags) sockets.set(tag, [...(sockets.get(tag) || []), socket]); },
    getWebSockets(tag) { return sockets.get(tag) || []; },
    storage: {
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
    async setAlarm(value) { this.alarmAt = value; },
    async deleteAll() { data.clear(); },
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
  const doObject = new AgentSessionCoordinator(stateMock("session:tenant-1:s1"), {});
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

test("authenticated WebSocket stream receives ready and event frames", async () => {
  const state = stateMock("session:tenant-1:s2");
  const sent = [];
  class Pair {
    constructor() {
      this[0] = { client: true };
      this[1] = {
        send(value) { sent.push(JSON.parse(value)); },
        serializeAttachment(value) { this.attachment = value; },
      };
    }
  }
  const doObject = new AgentSessionCoordinator(state, {
    WebSocketPair: Pair,
    createWebSocketResponse: () => new Response("upgraded", { status: 200 }),
  });
  await doObject.fetch(req("/sessions/s2", "POST", { agentId: "agent-1" }));
  const upgrade = new Request("https://do.internal/sessions/s2/stream", {
    headers: { "x-a2a-tenant-id": "tenant-1", "x-a2a-agent-id": "agent-1", upgrade: "websocket" },
  });
  assert.equal((await doObject.fetch(upgrade)).status, 200);
  assert.equal(sent[0].type, "session.ready");
  const pushed = await doObject.fetch(req("/sessions/s2/events", "POST", { eventId: "e2", type: "task.progress", payload: { percent: 20 } }));
  assert.equal(pushed.status, 201);
  assert.equal(sent[1].type, "session.event");
  assert.equal(sent[1].event.eventId, "e2");
});
test("WebSocket route requires upgrade and rejects missing session", async () => {
  const missing = new AgentSessionCoordinator(stateMock("session:tenant-1:missing"), {});
  assert.equal((await missing.fetch(req("/sessions/missing/stream"))).status, 404);
  const doObject = new AgentSessionCoordinator(stateMock("session:tenant-1:s3"), {});
  await doObject.fetch(req("/sessions/s3", "POST", { agentId: "agent-1" }));
  assert.equal((await doObject.fetch(req("/sessions/s3/stream"))).status, 426);
});

test("duplicate session creation cannot reset event sequence", async () => {
  const doObject = new AgentSessionCoordinator(stateMock("session:tenant-1:s2"), {});
  assert.equal((await doObject.fetch(req("/sessions/s2", "POST", { agentId: "agent-1" }))).status, 201);
  await doObject.fetch(req("/sessions/s2/events", "POST", { eventId: "e1", type: "task.progress", payload: {} }));
  assert.equal((await doObject.fetch(req("/sessions/s2", "POST", { agentId: "agent-1" }))).status, 409);
  const feed = await (await doObject.fetch(req("/sessions/s2/events?after=0"))).json();
  assert.equal(feed.events.length, 1);
  assert.equal(feed.events[0].sequence, 1);
});
test("Durable Object name rejects tenant/session header mismatch", async () => {
  const doObject = new AgentSessionCoordinator(stateMock("session:tenant-2:s1"), {});
  assert.equal((await doObject.fetch(req("/sessions/s1", "POST", { agentId: "agent-1" }))).status, 403);
});

test("session storage keys safely encode delimiter characters", async () => {
  const state = stateMock("session:tenant%3Aone:session%3Atwo");
  const doObject = new AgentSessionCoordinator(state, {});
  const opened = await doObject.fetch(new Request("https://do.internal/sessions/session%3Atwo", {
    method:"POST", headers:{"x-a2a-tenant-id":"tenant:one","x-a2a-agent-id":"agent-1","content-type":"application/json"},
    body:JSON.stringify({agentId:"agent-1"}),
  }));
  assert.equal(opened.status,201);
});
test("alarm removes expired session, event and dedupe state", async () => {
  const state = stateMock();
  const doObject = new AgentSessionCoordinator(state, {});
  await doObject.fetch(req("/sessions/s1","POST",{agentId:"agent-1"}));
  await doObject.fetch(req("/sessions/s1/events","POST",{eventId:"e1",type:"task.progress",payload:{}}));
  await state.storage.put("session:tenant-1:s1",{tenantId:"tenant-1",sessionId:"s1",agentId:"agent-1",status:"offline",expiresAt:0});
  await doObject.alarm();
  assert.equal((await state.storage.get("session:tenant-1:s1")),undefined);
  assert.equal((await state.storage.list({prefix:"event:"})).size,0);
});

test("closed sessions cannot be revived by heartbeat or reopened as a stream", async () => {
  const state = stateMock("session:tenant-1:s4");
  const doObject = new AgentSessionCoordinator(state, {});
  assert.equal((await doObject.fetch(req("/sessions/s4", "POST", { agentId: "agent-1" }))).status, 201);
  assert.equal((await doObject.fetch(req("/sessions/s4/close", "POST"))).status, 200);
  const heartbeat = await doObject.fetch(req("/sessions/s4/heartbeat", "POST"));
  assert.equal(heartbeat.status, 409);
  assert.equal((await heartbeat.json()).error, "session_closed");
  const stream = await doObject.fetch(new Request("https://do.internal/sessions/s4/stream", {
    headers: { "x-a2a-tenant-id": "tenant-1", "x-a2a-agent-id": "agent-1", upgrade: "websocket" },
  }));
  assert.equal(stream.status, 409);
});


test("session detail returns safe lifecycle metadata without tenant internals", async () => {
  const doObject = new AgentSessionCoordinator(stateMock(), {});
  await doObject.fetch(req("/sessions/s1", "POST", { agentId: "agent-1" }));
  await doObject.fetch(req("/sessions/s1/events", "POST", { eventId: "e1", type: "task.progress", payload: { percent: 20 } }));
  const response = await doObject.fetch(req("/sessions/s1"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.session.sessionId, "s1");
  assert.equal(body.session.agentId, "agent-1");
  assert.equal(body.session.status, "online");
  assert.equal(body.session.sequence, 1);
  assert.equal(body.session.closedAt, null);
  assert.equal(Object.prototype.hasOwnProperty.call(body.session, "tenantId"), false);
});

test("session detail distinguishes missing and expired sessions", async () => {
  const missing = new AgentSessionCoordinator(stateMock("session:tenant-1:missing"), {});
  assert.equal((await missing.fetch(req("/sessions/missing"))).status, 404);
  const state = stateMock("session:tenant-1:s1");
  const expired = new AgentSessionCoordinator(state, {});
  await state.storage.put("session:tenant-1:s1", { tenantId:"tenant-1",sessionId:"s1",agentId:"agent-1",status:"online",sequence:0,createdAt:1,heartbeatAt:1,expiresAt:0 });
  assert.equal((await expired.fetch(req("/sessions/s1"))).status, 410);
});
