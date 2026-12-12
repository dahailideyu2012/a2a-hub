import test from "node:test";
import assert from "node:assert/strict";
import { handleUsageDailyCsvExport } from "./usage-daily-export.js";

function fakeDb({ entity = { id: "agent-1" }, rows = [] } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return { bind(...args) { return {
        async first() { calls.push({ sql, args }); return entity; },
        async all() { calls.push({ sql, args }); return { results: rows }; },
      }; } };
    },
  };
}

test("tenant daily CSV is tenant-bound, UTC grouped, filtered and real CRLF", async () => {
  const db = fakeDb({ rows: [
    { day: "2026-12-01", event_count: 2, units: 5 },
    { day: "2026-12-02", event_count: 1, units: 3 },
  ] });
  const response = await handleUsageDailyCsvExport(
    new Request("https://hub/v1/usage/daily/export.csv?since=1764547200&until=1764806400&eventType=task.completed"),
    db, { tenantId: "tenant-1", scopes: ["usage:read"] }, "tenant", null, 1764547200,
  );
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/csv/);
  const body = await response.text();
  assert.equal(body, '"date","event_count","units"\r\n"2026-12-01","2","5"\r\n"2026-12-02","1","3"\r\n');
  assert.equal(db.calls.length, 1);
  assert.match(db.calls[0].sql, /WHERE tenant_id=\? AND occurred_at>=\? AND occurred_at<\?/);
  assert.match(db.calls[0].sql, /strftime\('%Y-%m-%d', occurred_at, 'unixepoch'\)/);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 1764547200, 1764806400, "task.completed", "task.completed", 367]);
});

test("Agent daily CSV checks both scopes before DB and retains disabled Agent identity", async () => {
  const deniedDb = fakeDb();
  const denied = await handleUsageDailyCsvExport(new Request("https://hub/export"), deniedDb,
    { tenantId: "tenant-1", scopes: ["agents:read"] }, "agent", "agent-1");
  assert.equal(denied.status, 403);
  assert.equal(deniedDb.calls.length, 0);

  const db = fakeDb({ entity: { id: "agent-1", status: "disabled" }, rows: [{ day: "2026-12-01", event_count: 1, units: 4 }] });
  const response = await handleUsageDailyCsvExport(new Request("https://hub/export?since=1764547200&until=1764806400"),
    db, { tenantId: "tenant-1", scopes: ["agents:read", "usage:read"] }, "agent", "agent-1");
  assert.equal(response.status, 200);
  assert.equal(db.calls.length, 2);
  assert.match(db.calls[0].sql, /FROM agents WHERE tenant_id=\? AND id=\?/);
  assert.match(db.calls[1].sql, /u\.tenant_id=\? AND a\.id=\?/);
  assert.deepEqual(db.calls[1].args, ["tenant-1", "agent-1", 1764547200, 1764806400, "", "", 367]);
});

test("API-key daily CSV preserves revoked-key history and never selects credentials", async () => {
  const db = fakeDb({ entity: { id: "key-1", status: "revoked" }, rows: [{ day: "2026-12-01", event_count: 4, units: 12 }] });
  const response = await handleUsageDailyCsvExport(new Request("https://hub/export?since=1764547200&until=1764806400"),
    db, { tenantId: "tenant-1", scopes: ["keys:read", "usage:read"] }, "api_key", "key-1");
  assert.equal(response.status, 200);
  assert.equal(db.calls.length, 2);
  assert.match(db.calls[0].sql, /FROM api_keys WHERE tenant_id=\? AND id=\?/);
  assert.match(db.calls[1].sql, /u\.tenant_id=\? AND k\.id=\?/);
  assert.doesNotMatch(db.calls[1].sql, /key_hash|secret/i);
});

test("daily CSV rejects malformed query parameters before database access", async () => {
  for (const query of ["since=", "until=abc", "eventType=unknown", "since=1&since=2", "extra=x", "since=2&until=1"]) {
    const db = fakeDb();
    const response = await handleUsageDailyCsvExport(new Request("https://hub/export?" + query), db,
      { tenantId: "tenant-1", scopes: ["usage:read"] }, "tenant");
    assert.equal(response.status, 400, query);
    assert.equal(db.calls.length, 0, query);
  }
});
