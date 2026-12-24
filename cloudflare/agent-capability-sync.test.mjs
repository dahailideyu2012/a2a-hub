import test from "node:test";
import assert from "node:assert/strict";
import { syncRemoteCapabilitySnapshot } from "./agent-capability-sync.js";

function database({ currentRevision = 2, currentJson = '[{"id":"chat","version":"1"},{"id":"search","version":"1"}]', changed = 1 } = {}) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return { sql, bind(...args) { return {
        sql,
        args,
        first: async () => {
          calls.push({ sql, args, kind: "first" });
          if (sql.startsWith("SELECT remote_capability_revision")) return { remote_capability_revision: currentRevision, remote_capabilities_json: currentJson };
          return null;
        },
        run: async () => ({ meta: { changes: 1 } }),
      }; } };
    },
    async batch(statements) {
      calls.push({ kind: "batch", sql: statements.map(x => x.sql) });
      return [{ meta: { changes: changed } }, { meta: { changes: changed } }];
    },
  };
}
const base = { tenantId: "tenant-1", agentId: "agent-1", revision: 3, now: 100, capabilities: [{ id: "chat", version: "2" }, { id: "files", version: "1" }] };

test("persists a newer canonical snapshot and records removed capabilities", async () => {
  const db = database();
  const result = await syncRemoteCapabilitySnapshot(db, base);
  assert.deepEqual(result, { applied: true, reason: null, revision: 3, removed: ["search"] });
  const batch = db.calls.find(x => x.kind === "batch");
  assert.match(batch.sql[0], /tenant_id=\\? AND id=\\? AND status='active' AND remote_capability_revision<\\?/);
  assert.match(batch.sql[1], /agent_capability_sync_events/);
});

test("does not overwrite stale or same-revision divergent remote snapshots", async () => {
  assert.equal((await syncRemoteCapabilitySnapshot(database(), { ...base, revision: 1 })).reason, "stale_remote_revision");
  assert.equal((await syncRemoteCapabilitySnapshot(database(), { ...base, revision: 2, capabilities: [{ id: "chat", version: "different" }] })).reason, "revision_content_conflict");
});

test("treats identical revision replay as idempotent", async () => {
  const snapshot = '[{"id":"chat","version":"1"},{"id":"search","version":"1"}]';
  const result = await syncRemoteCapabilitySnapshot(database({ currentJson: snapshot }), {
    ...base, revision: 2, capabilities: [{ id: "search", version: "1" }, { id: "chat", version: "1" }],
  });
  assert.equal(result.reason, "already_current");
});

test("rejects malformed identity, duplicate capabilities, and header injection", async () => {
  await assert.rejects(() => syncRemoteCapabilitySnapshot(database(), { ...base, tenantId: "../other" }), /tenantId/);
  await assert.rejects(() => syncRemoteCapabilitySnapshot(database(), { ...base, capabilities: [{ id: "x", version: "1" }, { id: "x", version: "2" }] }), /duplicate/);
  await assert.rejects(() => syncRemoteCapabilitySnapshot(database(), { ...base, etag: "x\\r\\nInjected: yes" }), /etag/);
});
