import test from "node:test";
import assert from "node:assert/strict";
import { createA2AJsonRpcAdapter, createHttpJsonAdapter, createTaskRuntime, handleTaskExecutionRequest, MAX_RESULT_BYTES } from "./task-runtime.js";

function runtimeDb({ taskStatus = "submitted", agentStatus = "active", targetAgentId = "agent-1", protocol = "http-json", endpoint = "https://agent.example/execute", taskJson = '{"input":"hello"}', claimChanges = 1, finalChanges = 1, usageChanges = 1, executionLeaseUntil = null, executionAttempts = 0 } = {}) {
  const calls = [];
  const task = { id:"task-1",tenant_id:"tenant-1",context_id:"ctx-1",initiator_agent_id:"initiator-1",target_agent_id:targetAgentId,idempotency_key:"submit-key",status:taskStatus,task_json:taskJson,execution_lease_until:executionLeaseUntil,execution_attempts:executionAttempts,execution_lease_token:null,execution_lease_generation:0 };
  const agent = { id:targetAgentId,tenant_id:"tenant-1",protocol,endpoint,status:agentStatus };
  let usageRow = null;
  const db = {
    calls,
    async batch(statements) {
      calls.push({sql:"BATCH",statements});
      for (const statement of statements) calls.push({sql:statement.sql,args:statement.args,method:"batch"});
      if (statements.some(s=>s.sql.includes("UPDATE a2a_tasks SET status='completed'")) && finalChanges===1) task.status="completed";
      return statements.map((s,i)=>({meta:{changes:i===0?finalChanges:1}}));
    },
    prepare(sql) {
      return { bind(...args) { return { sql,args,
        async first() {
          calls.push({sql,args,method:"first"});
          if (sql.includes("execution_lease_generation=execution_lease_generation+1")) {
            if (claimChanges!==1 || executionAttempts>=8) return null;
            task.status="working";task.execution_lease_token="a".repeat(32);task.execution_lease_until=args[3];task.execution_lease_generation+=1;
            return {execution_lease_token:"a".repeat(32),execution_attempts:executionAttempts+1||1,execution_lease_generation:task.execution_lease_generation};
          }
          if (sql.includes("FROM tenants t LEFT JOIN plan_catalog")) return {plan_code:"free",included_units:1000};
          if (sql.includes("FROM usage_events")) return usageRow;
          if (sql.includes("FROM a2a_tasks")) return task;
          if (sql.includes("FROM agents")) return agent;
          return null;
        },
        async run() {
          calls.push({sql,args,method:"run"});
          if (sql.startsWith("INSERT INTO usage_events")) {
            if (usageChanges===1) usageRow={id:args[0],units:args[4],event_type:args[3],request_id:args[5],agent_id:args[2]};
            return {meta:{changes:usageChanges}};
          }
          if (sql.includes("SET status='failed'")) task.status="failed";
          if (sql.includes("SET status=?")) task.status=args[0];
          return {meta:{changes:1}};
        },
      }; } };
    },
  };
  return {db,task,agent};
}


test("http-json adapter sends a versioned task envelope and accepts a JSON result", async () => {
  let captured;
  const adapter = createHttpJsonAdapter({
    fetchImpl: async (url, init) => {
      captured = { url: String(url), init };
      return new Response(JSON.stringify({ result: { answer: 42 } }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    },
  });
  const result = await adapter.execute({
    agent: { protocol: "http-json", endpoint: "https://agent.example/run" },
    task: { prompt: "hello" }, taskId: "t1", contextId: "c1",
  });
  assert.deepEqual(result, { answer: 42 });
  assert.equal(captured.url, "https://agent.example/run");
  assert.equal(captured.init.redirect, "manual");
  assert.deepEqual(JSON.parse(captured.init.body), {
    protocol: "a2a-hub.task.execute.v1", taskId: "t1", contextId: "c1", task: { prompt: "hello" },
  });
});

test("http-json adapter rejects redirects and marks transient HTTP failures retryable", async () => {
  const redirect = createHttpJsonAdapter({ fetchImpl: async () => new Response(null, { status: 302 }) });
  await assert.rejects(() => redirect.execute({
    agent: { protocol: "http-json", endpoint: "https://agent.example/run" }, task: {}, taskId: "t1", contextId: "c1",
  }), (error) => error.code === "agent_redirect_rejected" && error.retryable !== true);
  const unavailable = createHttpJsonAdapter({ fetchImpl: async () => new Response("busy", { status: 503 }) });
  await assert.rejects(() => unavailable.execute({
    agent: { protocol: "http-json", endpoint: "https://agent.example/run" }, task: {}, taskId: "t1", contextId: "c1",
  }), (error) => error.code === "agent_http_503" && error.retryable === true);
});

test("http-json adapter rejects unsafe endpoints and oversized results", async () => {
  const adapter = createHttpJsonAdapter({ fetchImpl: async () => new Response("{}") });
  await assert.rejects(() => adapter.execute({
    agent: { protocol: "http-json", endpoint: "http://agent.example/run" }, task: {}, taskId: "t1", contextId: "c1",
  }), (error) => error.code === "agent_endpoint_unsafe");
  const oversized = createHttpJsonAdapter({
    fetchImpl: async () => new Response(JSON.stringify({ result: "x".repeat(MAX_RESULT_BYTES + 1) }), {
      headers: { "content-type": "application/json" },
    }),
  });
  await assert.rejects(() => oversized.execute({
    agent: { protocol: "http-json", endpoint: "https://agent.example/run" }, task: {}, taskId: "t1", contextId: "c1",
  }), (error) => error.code === "agent_result_too_large");
});

test("runtime claims a submitted task once and persists completed result", async () => {
  const { db } = runtimeDb();
  const runtime = createTaskRuntime({
    db, adapters: [{ protocol: "http-json", async execute(input) {
      assert.equal(input.tenantId, "tenant-1");
      assert.deepEqual(input.task, { input: "hello" });
      return { output: "done" };
    } }],
    now: () => 123,
  });
  const result = await runtime.execute({ tenantId: "tenant-1", taskId: "task-1" });
  assert.equal(result.status, "completed");
  assert.deepEqual(result.result, { output: "done" });
  assert.equal(typeof result.resultMessageId, "string");
  assert.ok(db.calls.some((call) => call.sql.includes("status='working'")));
  assert.ok(db.calls.some((call) => call.sql.includes("status='completed'")));
});

test("runtime does not re-execute terminal or already-claimed tasks", async () => {
  for (const taskStatus of ["completed", "working"]) {
    const { db } = runtimeDb({ taskStatus, executionLeaseUntil: taskStatus === "working" ? Number.MAX_SAFE_INTEGER : null });
    let executions = 0;
    const runtime = createTaskRuntime({ db, adapters: [{ protocol: "http-json", async execute() { executions++; } }] });
    const result = await runtime.execute({ tenantId: "tenant-1", taskId: "task-1" });
    assert.equal(result.status, "ignored");
    assert.equal(executions, 0);
  }
});

test("runtime restores submitted state for retryable Agent failures", async () => {
  const { db } = runtimeDb();
  const runtime = createTaskRuntime({
    db,
    adapters: [{ protocol: "http-json", async execute() { const error = new Error("busy"); error.code = "agent_busy"; error.retryable = true; throw error; } }],
    now: () => 456,
  });
  await assert.rejects(() => runtime.execute({ tenantId: "tenant-1", taskId: "task-1" }), (error) => error.retryable === true);
  assert.ok(db.calls.some((call) => call.sql.includes("SET status=?") && call.args[0] === "submitted"));
});

test("runtime fails unsupported Agent protocols without calling an adapter", async () => {
  const { db } = runtimeDb({ protocol: "unknown-protocol" });
  const runtime = createTaskRuntime({ db, adapters: [] });
  const result = await runtime.execute({ tenantId: "tenant-1", taskId: "task-1" });
  assert.equal(result.status, "failed");
  assert.equal(result.error.code, "agent_protocol_unsupported");
  assert.ok(db.calls.some((call) => call.sql.includes("SET status=?") && call.args[0] === "failed"));
});

test("private handler rejects non-queue requests and tenant/task header mismatches", async () => {
  const { db } = runtimeDb();
  const wrongMethod = await handleTaskExecutionRequest(new Request("https://internal.example/execute", {
    method: "GET", headers: { "x-a2a-internal": "task-queue" },
  }), { A2A_HUB_DB: db });
  assert.equal(wrongMethod.status, 404);
  const mismatch = await handleTaskExecutionRequest(new Request("https://internal.example/execute", {
    method: "POST",
    headers: { "content-type": "application/json", "x-a2a-internal": "task-queue", "x-a2a-tenant-id": "tenant-1", "x-a2a-task-id": "task-1" },
    body: JSON.stringify({ tenantId: "other-tenant", taskId: "task-1" }),
  }), { A2A_HUB_DB: db });
  assert.equal(mismatch.status, 400);
});


test("runtime reclaims an expired working task with a fresh fenced lease", async () => {
  const { db } = runtimeDb({ taskStatus: "working", executionLeaseUntil: 100 });
  const runtime = createTaskRuntime({
    db,
    adapters: [{ protocol: "http-json", async execute() { return { recovered: true }; } }],
    now: () => 200,
    leaseSeconds: 120,
  });
  const result = await runtime.execute({ tenantId: "tenant-1", taskId: "task-1" });
  assert.equal(result.status, "completed");
  assert.deepEqual(result.result, { recovered: true });
  assert.equal(typeof result.resultMessageId, "string");
  const claim = db.calls.find((call) => call.sql.includes("execution_lease_generation=execution_lease_generation+1"));
  assert.ok(claim);
  assert.match(claim.sql, /status='working' AND execution_lease_until<=\\?/);
  assert.equal(claim.args[3], 320);
  assert.equal(claim.args[6], 200);
  assert.ok(claim.sql.includes("execution_lease_generation=execution_lease_generation+1"));
  assert.ok(db.calls.some((call) => call.sql.includes("execution_lease_token=?")));
});

test("runtime does not steal a non-expired working task lease", async () => {
  const { db } = runtimeDb({ taskStatus: "working", executionLeaseUntil: 500 });
  let executions = 0;
  const runtime = createTaskRuntime({
    db, adapters: [{ protocol: "http-json", async execute() { executions++; } }], now: () => 200,
  });
  const result = await runtime.execute({ tenantId: "tenant-1", taskId: "task-1" });
  assert.deepEqual(result, { status: "ignored", reason: "task_execution_lease_active" });
  assert.equal(executions, 0);
  assert.equal(db.calls.some((call) => call.sql.includes("RETURNING execution_lease_token")), false);
});


test("runtime marks submitted tasks failed and dead-letters when execution attempts are exhausted", async () => {
  const { db } = runtimeDb({ executionAttempts: 8 });
  let executions = 0;
  const runtime = createTaskRuntime({
    db, adapters: [{ protocol: "http-json", async execute() { executions++; return {}; } }], now: () => 700,
  });
  const result = await runtime.execute({ tenantId: "tenant-1", taskId: "task-1" });
  assert.equal(result.status, "failed");
  assert.equal(result.error.code, "task_execution_attempts_exhausted");
  assert.equal(executions, 0);
  const batch = db.calls.find((call) => call.sql === "BATCH");
  assert.equal(batch.statements.length, 2);
  assert.ok(batch.statements[0].sql.includes("status='failed'"));
  assert.ok(batch.statements[1].sql.includes("status='dead'"));
  assert.ok(batch.statements[1].sql.includes("EXISTS (SELECT 1 FROM a2a_tasks"));
});

test("http-json adapter cancels an oversized response stream without buffering it fully", async () => {
  let canceled = 0;
  const adapter = createHttpJsonAdapter({
    fetchImpl: async () => new Response(new ReadableStream({
      pull(controller) { controller.enqueue(new Uint8Array(MAX_RESULT_BYTES + 1)); },
      cancel() { canceled++; },
    }), { headers: { "content-type": "application/json" } }),
  });
  await assert.rejects(() => adapter.execute({
    agent: { protocol: "http-json", endpoint: "https://agent.example/run" }, task: {}, taskId: "t1", contextId: "c1",
  }), (error) => error.code === "agent_result_too_large");
  assert.equal(canceled, 1);
});


test("A2A JSON-RPC v0.3 adapter sends message/send and accepts a completed Task", async () => {
  let captured;
  const adapter = createA2AJsonRpcAdapter({
    fetchImpl: async (url, init) => {
      captured = { url: String(url), init };
      return new Response(JSON.stringify({
        jsonrpc: "2.0", id: "task-1",
        result: { id: "remote-task", status: { state: "completed" }, artifacts: [] },
      }), { headers: { "content-type": "application/json" } });
    },
  });
  const result = await adapter.execute({
    agent: { protocol: "a2a-jsonrpc-v0.3", endpoint: "https://a2a.example/rpc" },
    task: { prompt: "hello" }, taskId: "task-1", contextId: "context-1",
  });
  assert.equal(result.id, "remote-task");
  assert.equal(captured.url, "https://a2a.example/rpc");
  const request = JSON.parse(captured.init.body);
  assert.equal(request.jsonrpc, "2.0");
  assert.equal(request.method, "message/send");
  assert.equal(request.id, "task-1");
  assert.equal(request.params.message.messageId, "task-1");
  assert.equal(request.params.message.contextId, "context-1");
  assert.deepEqual(request.params.message.parts, [{ kind: "text", text: '{"prompt":"hello"}' }]);
  assert.equal(request.params.configuration.blocking, true);
});

test("A2A JSON-RPC adapter accepts Agent Messages and retries nonterminal remote Tasks", async () => {
  const messageAdapter = createA2AJsonRpcAdapter({
    fetchImpl: async () => new Response(JSON.stringify({
      jsonrpc: "2.0", id: "task-2",
      result: { role: "agent", messageId: "agent-message-2", parts: [{ kind: "text", text: "done" }] },
    }), { headers: { "content-type": "application/json" } }),
  });
  const message = await messageAdapter.execute({
    agent: { protocol: "a2a-jsonrpc-v0.3", endpoint: "https://a2a.example/rpc" },
    task: {}, taskId: "task-2", contextId: "ctx",
  });
  assert.equal(message.role, "agent");

  const pendingAdapter = createA2AJsonRpcAdapter({
    fetchImpl: async () => new Response(JSON.stringify({
      jsonrpc: "2.0", id: "task-3",
      result: { id: "remote-3", status: { state: "working" } },
    }), { headers: { "content-type": "application/json" } }),
  });
  await assert.rejects(() => pendingAdapter.execute({
    agent: { protocol: "a2a-jsonrpc-v0.3", endpoint: "https://a2a.example/rpc" },
    task: {}, taskId: "task-3", contextId: "ctx",
  }), (error) => error.code === "a2a_remote_task_pending" && error.retryable === true);
});

test("A2A JSON-RPC adapter rejects mismatched response ids and permanent remote failures", async () => {
  const mismatch = createA2AJsonRpcAdapter({
    fetchImpl: async () => new Response(JSON.stringify({
      jsonrpc: "2.0", id: "wrong-id", result: { role: "agent", parts: [] },
    }), { headers: { "content-type": "application/json" } }),
  });
  await assert.rejects(() => mismatch.execute({
    agent: { protocol: "a2a-jsonrpc-v0.3", endpoint: "https://a2a.example/rpc" },
    task: {}, taskId: "task-4", contextId: "ctx",
  }), (error) => error.code === "a2a_response_invalid");

  const failed = createA2AJsonRpcAdapter({
    fetchImpl: async () => new Response(JSON.stringify({
      jsonrpc: "2.0", id: "task-5",
      result: { id: "remote-5", status: { state: "failed" } },
    }), { headers: { "content-type": "application/json" } }),
  });
  await assert.rejects(() => failed.execute({
    agent: { protocol: "a2a-jsonrpc-v0.3", endpoint: "https://a2a.example/rpc" },
    task: {}, taskId: "task-5", contextId: "ctx",
  }), (error) => error.code === "a2a_remote_task_failed" && error.retryable !== true);
});


test("A2A JSON-RPC rejects malformed envelopes and malformed error objects", async () => {
  for (const payload of [
    { jsonrpc: "2.0", id: "bad-1", result: {}, error: { code: -1, message: "bad" } },
    { jsonrpc: "2.0", id: "bad-1" },
    { jsonrpc: "2.0", id: "bad-1", error: { code: "-32000", message: "bad" } },
    { jsonrpc: "2.0", id: "bad-1", error: { code: -32000, message: "" } },
  ]) {
    const adapter = createA2AJsonRpcAdapter({
      fetchImpl: async () => new Response(JSON.stringify(payload), { headers: { "content-type": "application/json" } }),
    });
    await assert.rejects(() => adapter.execute({
      agent: { protocol: "a2a-jsonrpc-v0.3", endpoint: "https://a2a.example/rpc" },
      task: {}, taskId: "bad-1", contextId: "ctx",
    }), (error) => error.code === "a2a_response_invalid");
  }
});

test("A2A JSON-RPC classifies Task states without retrying interactive states", async () => {
  const run = async (state) => {
    const adapter = createA2AJsonRpcAdapter({
      fetchImpl: async () => new Response(JSON.stringify({
        jsonrpc: "2.0", id: "state-1",
        result: { id: "remote-1", status: { state } },
      }), { headers: { "content-type": "application/json" } }),
    });
    return adapter.execute({
      agent: { protocol: "a2a-jsonrpc-v0.3", endpoint: "https://a2a.example/rpc" },
      task: {}, taskId: "state-1", contextId: "ctx",
    });
  };
  for (const state of ["submitted", "working"]) {
    await assert.rejects(() => run(state), (error) => error.code === "a2a_remote_task_pending" && error.retryable === true);
  }
  for (const state of ["input-required", "auth-required"]) {
    await assert.rejects(() => run(state), (error) => error.code === "a2a_remote_task_" + state && error.retryable !== true);
  }
  for (const state of ["failed", "canceled", "rejected"]) {
    await assert.rejects(() => run(state), (error) => error.code === "a2a_remote_task_" + state && error.retryable !== true);
  }
  await assert.rejects(() => run("not-a-task-state"), (error) => error.code === "a2a_result_invalid");
});

test("A2A JSON-RPC requires a structurally valid Agent Message or Task", async () => {
  for (const result of [
    { role: "agent", parts: [] },
    { role: "user", messageId: "m1", parts: [] },
    { id: "remote-1", status: { state: "completed" } },
  ]) {
    const adapter = createA2AJsonRpcAdapter({
      fetchImpl: async () => new Response(JSON.stringify({
        jsonrpc: "2.0", id: "shape-1", result,
      }), { headers: { "content-type": "application/json" } }),
    });
    if (result.id) {
      const valid = await adapter.execute({
        agent: { protocol: "a2a-jsonrpc-v0.3", endpoint: "https://a2a.example/rpc" },
        task: {}, taskId: "shape-1", contextId: "ctx",
      });
      assert.equal(valid.id, "remote-1");
    } else {
      await assert.rejects(() => adapter.execute({
        agent: { protocol: "a2a-jsonrpc-v0.3", endpoint: "https://a2a.example/rpc" },
        task: {}, taskId: "shape-1", contextId: "ctx",
      }), (error) => error.code === "a2a_result_invalid");
    }
  }
});

test("A2A JSON-RPC response size limit cancels an oversized response stream", async () => {
  let canceled = 0;
  const adapter = createA2AJsonRpcAdapter({
    fetchImpl: async () => new Response(new ReadableStream({
      pull(controller) { controller.enqueue(new Uint8Array(MAX_RESULT_BYTES + 1)); },
      cancel() { canceled++; },
    }), { headers: { "content-type": "application/json" } }),
  });
  await assert.rejects(() => adapter.execute({
    agent: { protocol: "a2a-jsonrpc-v0.3", endpoint: "https://a2a.example/rpc" },
    task: {}, taskId: "oversized", contextId: "ctx",
  }), (error) => error.code === "a2a_result_too_large");
  assert.equal(canceled, 1);
});

test("runtime meters a fenced Agent execution and atomically persists result message plus delivery outbox",async()=>{
 const {db}=runtimeDb();const runtime=createTaskRuntime({db,adapters:[{protocol:"http-json",async execute(){return {answer:42};}}],now:()=>900});
 const result=await runtime.execute({tenantId:"tenant-1",taskId:"task-1"});assert.equal(result.status,"completed");assert.equal(typeof result.resultMessageId,"string");
 const usage=db.calls.find(x=>x.sql?.startsWith("INSERT INTO usage_events"));assert.ok(usage);assert.match(usage.sql,/execution_lease_token=\?/);
 const batch=db.calls.find(x=>x.sql==="BATCH"&&x.statements.some(s=>s.sql.includes("INSERT INTO messages")));assert.ok(batch);assert.ok(batch.statements.some(s=>s.sql.includes("INSERT INTO delivery_outbox")));
});
test("runtime does not call the remote Agent when execution quota cannot be reserved",async()=>{
 const {db,task}=runtimeDb({usageChanges:0});let executions=0;const runtime=createTaskRuntime({db,adapters:[{protocol:"http-json",async execute(){executions++;return {};}}],now:()=>901});
 const result=await runtime.execute({tenantId:"tenant-1",taskId:"task-1"});assert.equal(result.status,"failed");assert.equal(result.error.code,"quota_exceeded");assert.equal(executions,0);assert.equal(task.status,"failed");
});
