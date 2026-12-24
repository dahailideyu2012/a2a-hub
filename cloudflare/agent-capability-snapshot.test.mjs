import test from "node:test";
import assert from "node:assert/strict";
import { reconcileCapabilitySnapshot } from "./agent-capability-snapshot.js";
const local = { revision: 4, capabilities: [{ id: "chat", version: "1" }, { id: "search", version: "1" }] };
test("applies a newer authoritative snapshot and reports removals", () => {
  const result = reconcileCapabilitySnapshot(local, { revision: 5, capabilities: [{ id: "chat", version: "2" }, { id: "files", version: "1" }] });
  assert.equal(result.applied, true);
  assert.deepEqual(result.removed, ["search"]);
  assert.deepEqual(result.snapshot.capabilities.map(x => x.id), ["chat", "files"]);
});
test("ignores stale snapshots and treats identical revision replay as idempotent", () => {
  assert.equal(reconcileCapabilitySnapshot(local, { revision: 3, capabilities: [] }).reason, "stale_remote_revision");
  assert.equal(reconcileCapabilitySnapshot(local, { revision: 4, capabilities: [...local.capabilities].reverse() }).reason, "already_current");
});
test("rejects divergent content at the same revision without overwriting local state", () => {
  const result = reconcileCapabilitySnapshot(local, { revision: 4, capabilities: [{ id: "chat", version: "2" }] });
  assert.equal(result.reason, "revision_content_conflict");
  assert.equal(result.snapshot.capabilities[0].version, "1");
});
test("sorts deterministically and does not mutate input snapshots", () => {
  const remote = { revision: 5, capabilities: [{ id: "z" }, { id: "a" }] };
  const result = reconcileCapabilitySnapshot(local, remote);
  assert.deepEqual(result.snapshot.capabilities.map(x => x.id), ["a", "z"]);
  assert.equal(remote.capabilities[0].id, "z");
});
test("rejects duplicate IDs, malformed identities and oversized snapshots", () => {
  assert.throws(() => reconcileCapabilitySnapshot(local, { revision: 5, capabilities: [{ id: "x" }, { id: "x" }] }), /duplicate/);
  assert.throws(() => reconcileCapabilitySnapshot(local, { revision: 5, capabilities: [{ id: "../x" }] }), /invalid/);
  assert.throws(() => reconcileCapabilitySnapshot(local, { revision: 5, capabilities: Array(501).fill({ id: "x" }) }), /invalid/);
});
