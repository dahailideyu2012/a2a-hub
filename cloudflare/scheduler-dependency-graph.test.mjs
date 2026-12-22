import test from "node:test";
import assert from "node:assert/strict";
import { getAutomationTaskDependencyGraph, MAX_DEPTH, MAX_NODES } from "./scheduler-dependency-graph.js";

function fakeDb(rows = []) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      const call = { sql, args: [] };
      calls.push(call);
      const statement = {
        bind(...args) { call.args = args; return statement; },
        async all() { return { results: rows }; },
      };
      return statement;
    },
  };
}

const row = (task_key, depth, status = "ready", dependency_keys_json = "[]") => ({
  task_key, depth, lane: "agent_interconnect", status, priority: 50,
  attempt_count: 1, max_attempts: 3, available_at: 10, created_at: 1,
  updated_at: 2, completed_at: null, last_error_code: "retry_wait",
  dependency_keys_json,
});

test("returns a bounded dependency graph with sanitized task projections", async () => {
  const db = fakeDb([
    row("TASK-ROOT", 0, "ready", '["TASK-DEP"]'),
    row("TASK-DEP", 1, "completed", '["TASK-BASE"]'),
    row("TASK-BASE", 2, "completed"),
  ]);
  const result = await getAutomationTaskDependencyGraph(db, "TASK-ROOT", { maxDepth: 4, maxNodes: 10 });
  assert.equal(result.found, true);
  assert.equal(result.truncated, false);
  assert.deepEqual(result.nodes.map((node) => [node.taskKey, node.depth]), [
    ["TASK-ROOT", 0], ["TASK-DEP", 1], ["TASK-BASE", 2],
  ]);
  assert.deepEqual(result.nodes[0].dependencyKeys, ["TASK-DEP"]);
  assert.equal(result.nodes[1].status, "completed");
  assert.equal("payload" in result.nodes[0], false);
  assert.equal("description" in result.nodes[0], false);
  assert.equal("leaseToken" in result.nodes[0], false);
  assert.match(db.calls[0].sql, /WITH RECURSIVE dependency_walk/);
  assert.match(db.calls[0].sql, /json_each\(parent\.dependency_keys_json\)/);
  assert.match(db.calls[0].sql, /visited\.value=dep\.value/);
  assert.deepEqual(db.calls[0].args, ["TASK-ROOT", 4, 11]);
});

test("reports a missing root without leaking unrelated task data", async () => {
  const db = fakeDb([]);
  const result = await getAutomationTaskDependencyGraph(db, "MISSING-1");
  assert.equal(result.found, false);
  assert.deepEqual(result.nodes, []);
  assert.deepEqual(db.calls[0].args, ["MISSING-1", 8, 101]);
});

test("preserves missing dependency references as explicit missing nodes", async () => {
  const db = fakeDb([row("TASK-ROOT", 0, "blocked", '["MISSING-DEP"]'), {
    task_key: "MISSING-DEP", depth: 1, lane: null, status: null,
    priority: null, attempt_count: null, max_attempts: null, available_at: null,
    created_at: null, updated_at: null, completed_at: null, last_error_code: null,
    dependency_keys_json: null,
  }]);
  const result = await getAutomationTaskDependencyGraph(db, "TASK-ROOT");
  assert.equal(result.nodes[1].exists, false);
  assert.equal(result.nodes[1].status, "missing");
});

test("marks node-budget overflow as truncated and never returns more than maxNodes", async () => {
  const db = fakeDb([row("A-1", 0), row("A-2", 1), row("A-3", 1)]);
  const result = await getAutomationTaskDependencyGraph(db, "A-1", { maxDepth: 2, maxNodes: 2 });
  assert.equal(result.truncated, true);
  assert.equal(result.nodes.length, 2);
  assert.deepEqual(db.calls[0].args, ["A-1", 2, 3]);
});

test("sanitizes unexpected error codes and malformed dependency JSON", async () => {
  const unsafe = { ...row("TASK-ROOT"), last_error_code: "secret token\nvalue", dependency_keys_json: "{}" };
  const db = fakeDb([unsafe]);
  const result = await getAutomationTaskDependencyGraph(db, "TASK-ROOT");
  assert.equal(result.nodes[0].lastErrorCode, null);
  assert.deepEqual(result.nodes[0].dependencyKeys, []);
});

test("rejects invalid keys and bounds before touching the database", async () => {
  const db = fakeDb();
  for (const key of ["", "../bad", "a".repeat(97), 42]) {
    await assert.rejects(() => getAutomationTaskDependencyGraph(db, key), /taskKey/);
  }
  for (const options of [
    { maxDepth: -1 }, { maxDepth: MAX_DEPTH + 1 }, { maxDepth: 1.5 },
    { maxNodes: 0 }, { maxNodes: MAX_NODES + 1 }, { maxNodes: "10" },
  ]) {
    await assert.rejects(() => getAutomationTaskDependencyGraph(db, "TASK-1", options), /maxDepth|maxNodes/);
  }
  assert.equal(db.calls.length, 0);
});

test("depth zero returns only the root and SQL applies depth and row caps", async () => {
  const db = fakeDb([row("TASK-ROOT", 0)]);
  const result = await getAutomationTaskDependencyGraph(db, "TASK-ROOT", { maxDepth: 0, maxNodes: 1 });
  assert.equal(result.nodes.length, 1);
  assert.match(db.calls[0].sql, /WHERE walk\.depth<\?/);
  assert.match(db.calls[0].sql, /ORDER BY 2 ASC,1 ASC LIMIT \?/);
  assert.deepEqual(db.calls[0].args, ["TASK-ROOT", 0, 2]);
});
