const MAX_RESULT_BYTES = 96 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;
const PROTOCOL = "http-json";

function executionError(code, message, retryable = false) {
  const error = new Error(message);
  error.code = code;
  error.retryable = retryable;
  return error;
}

async function readLimitedText(response, maximumBytes) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximumBytes) {
        try { await reader.cancel(); } catch {}
        throw executionError("agent_result_too_large", "Agent result exceeds 96 KiB");
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

function validateEndpoint(value) {
  let endpoint;
  try { endpoint = new URL(value); } catch {
    throw executionError("agent_endpoint_invalid", "Agent endpoint is invalid");
  }
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password ||
      endpoint.hash || !endpoint.hostname || endpoint.hostname.includes(":") ||
      /^\d+(?:\.\d+){3}$/.test(endpoint.hostname) ||
      endpoint.hostname === "localhost" || endpoint.hostname.endsWith(".localhost") ||
      endpoint.hostname.endsWith(".local") || endpoint.hostname.endsWith(".internal") ||
      endpoint.hostname.endsWith(".test") || !endpoint.hostname.includes(".")) {
    throw executionError("agent_endpoint_unsafe", "Agent endpoint must be a public HTTPS URL");
  }
  return endpoint;
}

export function createHttpJsonAdapter({ fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (typeof fetchImpl !== "function") throw new TypeError("fetchImpl must be a function");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120_000) {
    throw new RangeError("timeoutMs must be between 100 and 120000");
  }
  return {
    protocol: PROTOCOL,
    async execute({ agent, task, taskId, contextId, signal }) {
      if (!agent || agent.protocol !== PROTOCOL || !agent.endpoint) {
        throw executionError("agent_protocol_unsupported", "Agent does not expose the http-json execution protocol");
      }
      const endpoint = validateEndpoint(agent.endpoint);
      let response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          redirect: "manual",
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({
            protocol: "a2a-hub.task.execute.v1",
            taskId,
            contextId,
            task,
          }),
        });
      } catch (error) {
        if (signal?.aborted) throw executionError("task_cancelled", "Task cancellation requested");
        throw executionError("agent_transport_failed", error?.name === "TimeoutError" ? "Agent execution timed out" : "Agent endpoint is unavailable", true);
      }
      if (response.status >= 300 && response.status < 400) {
        try { await response.body?.cancel(); } catch {}
        throw executionError("agent_redirect_rejected", "Agent redirects are not followed");
      }
      if (!response.ok) {
        try { await response.body?.cancel(); } catch {}
        const retryable = response.status === 408 || response.status === 425 ||
          response.status === 429 || response.status >= 500;
        throw executionError("agent_http_" + response.status, "Agent returned HTTP " + response.status, retryable);
      }
      const contentType = response.headers.get("content-type") || "";
      if (!/^application\/(?:[a-z0-9.+-]*\+)?json(?:\s*;|$)/i.test(contentType)) {
        try { await response.body?.cancel(); } catch {}
        throw executionError("agent_response_not_json", "Agent response must be JSON");
      }
      const text = await readLimitedText(response, MAX_RESULT_BYTES);
      let decoded;
      try { decoded = JSON.parse(text); } catch {
        throw executionError("agent_response_invalid_json", "Agent response is not valid JSON");
      }
      if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
        throw executionError("agent_response_invalid", "Agent response must be a JSON object");
      }
      return Object.prototype.hasOwnProperty.call(decoded, "result") ? decoded.result : decoded;
    },
  };
}

export function createA2AJsonRpcAdapter({ fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (typeof fetchImpl !== "function") throw new TypeError("fetchImpl must be a function");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120_000) {
    throw new RangeError("timeoutMs must be between 100 and 120000");
  }
  return {
    protocol: "a2a-jsonrpc-v0.3",
    async execute({ agent, task, taskId, contextId, signal }) {
      if (!agent || agent.protocol !== "a2a-jsonrpc-v0.3" || !agent.endpoint) {
        throw executionError("agent_protocol_unsupported", "Agent does not expose the A2A JSON-RPC v0.3 protocol");
      }
      const endpoint = validateEndpoint(agent.endpoint);
      const requestBody = {
        jsonrpc: "2.0",
        id: taskId,
        method: "message/send",
        params: {
          message: {
            messageId: taskId,
            contextId,
            role: "user",
            parts: [{ kind: "text", text: JSON.stringify(task) }],
          },
          configuration: {
            blocking: true,
            acceptedOutputModes: ["application/json", "text/plain"],
          },
          metadata: { "a2a-hub": { taskId } },
        },
      };
      let response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          redirect: "manual",
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            "a2a-version": "0.3",
          },
          body: JSON.stringify(requestBody),
        });
      } catch (error) {
        if (signal?.aborted) throw executionError("task_cancelled", "Task cancellation requested");
        throw executionError("a2a_transport_failed", error?.name === "TimeoutError" ? "A2A Agent timed out" : "A2A Agent endpoint is unavailable", true);
      }
      if (response.status >= 300 && response.status < 400) {
        try { await response.body?.cancel(); } catch {}
        throw executionError("a2a_redirect_rejected", "A2A Agent redirects are not followed");
      }
      if (!response.ok) {
        try { await response.body?.cancel(); } catch {}
        const retryable = response.status === 408 || response.status === 425 ||
          response.status === 429 || response.status >= 500;
        throw executionError("a2a_http_" + response.status, "A2A Agent returned HTTP " + response.status, retryable);
      }
      const contentType = response.headers.get("content-type") || "";
      if (!/^application\/(?:[a-z0-9.+-]*\+)?json(?:\s*;|$)/i.test(contentType)) {
        try { await response.body?.cancel(); } catch {}
        throw executionError("a2a_response_not_json", "A2A JSON-RPC response must be JSON");
      }
      let decoded;
      try { decoded = JSON.parse(await readLimitedText(response, MAX_RESULT_BYTES)); } catch (error) {
        if (error.code === "agent_result_too_large") {
          throw executionError("a2a_result_too_large", "A2A response exceeds 96 KiB");
        }
        throw executionError("a2a_response_invalid_json", "A2A response is not valid JSON");
      }
      if (!decoded || decoded.jsonrpc !== "2.0" || decoded.id !== taskId) {
        throw executionError("a2a_response_invalid", "A2A JSON-RPC response id or version does not match");
      }
      const hasResult = Object.prototype.hasOwnProperty.call(decoded, "result");
      const hasError = Object.prototype.hasOwnProperty.call(decoded, "error");
      if (hasResult === hasError) {
        throw executionError("a2a_response_invalid", "A2A JSON-RPC response must contain exactly one of result or error");
      }
      if (hasError) {
        const rpcError = decoded.error;
        if (!rpcError || typeof rpcError !== "object" || Array.isArray(rpcError) ||
            !Number.isInteger(rpcError.code) || typeof rpcError.message !== "string" || !rpcError.message.trim()) {
          throw executionError("a2a_response_invalid", "A2A JSON-RPC error object is malformed");
        }
        // JSON-RPC application errors are protocol-level responses, not transport failures.
        // Retry only when a future adapter explicitly defines a retryable error contract.
        throw executionError("a2a_rpc_" + String(rpcError.code), "A2A Agent returned a JSON-RPC error");
      }
      const result = decoded.result;
      if (!result || typeof result !== "object" || Array.isArray(result)) {
        throw executionError("a2a_result_invalid", "A2A result must be a Task or Message object");
      }
      if (Object.prototype.hasOwnProperty.call(result, "status")) {
        const state = result.status && typeof result.status.state === "string"
          ? result.status.state.toLowerCase()
          : "";
        const validStates = new Set(["submitted", "working", "input-required", "completed", "canceled", "failed", "rejected", "auth-required"]);
        if (typeof result.id !== "string" || !result.id.trim() || !validStates.has(state)) {
          throw executionError("a2a_result_invalid", "A2A Task must include an id and a supported status state");
        }
        if (state === "completed") return result;
        if (state === "failed" || state === "canceled" || state === "rejected") {
          throw executionError("a2a_remote_task_" + state, "Remote A2A task ended in " + state);
        }
        if (state === "input-required" || state === "auth-required") {
          throw executionError("a2a_remote_task_" + state, "Remote A2A task requires " + (state === "input-required" ? "additional input" : "authentication") + "; interactive continuation is not supported");
        }
        throw executionError("a2a_remote_task_pending", "Remote A2A task is not terminal", true);
      }
      if (result.role === "agent" && typeof result.messageId === "string" &&
          result.messageId.trim() && Array.isArray(result.parts)) return result;
      throw executionError("a2a_result_invalid", "A2A result must be a valid Task or Agent Message");
    },
  };
}

export function createTaskRuntime({ db, adapters = [createHttpJsonAdapter(), createA2AJsonRpcAdapter()], now = () => Math.floor(Date.now() / 1000), leaseSeconds = 120, maxExecutionAttempts = 8 }) {
  if (!db || typeof db.prepare !== "function") throw new TypeError("db is required");
  if (!Number.isInteger(leaseSeconds) || leaseSeconds < 30 || leaseSeconds > 900) throw new RangeError("leaseSeconds must be between 30 and 900");
  if (!Number.isInteger(maxExecutionAttempts) || maxExecutionAttempts < 1 || maxExecutionAttempts > 32) throw new RangeError("maxExecutionAttempts must be between 1 and 32");
  const adapterMap = new Map(adapters.map((adapter) => [adapter.protocol, adapter]));
  return {
    async execute({ tenantId, taskId }) {
      if (typeof tenantId !== "string" || !tenantId.trim() ||
          typeof taskId !== "string" || !taskId.trim()) {
        throw executionError("task_identity_invalid", "Tenant and task identity are required");
      }
      const taskRow = await db.prepare(
        "SELECT id,tenant_id,context_id,target_agent_id,status,task_json,execution_attempts,execution_lease_until,cancel_requested_at FROM a2a_tasks WHERE tenant_id=? AND id=? LIMIT 1"
      ).bind(tenantId, taskId).first();
      if (!taskRow) return { status: "ignored", reason: "task_not_found" };
      if (["completed", "failed", "canceled"].includes(taskRow.status)) {
        return { status: "ignored", reason: "task_terminal" };
      }
      const claimedAt = now();
      if (taskRow.status === "working" && Number(taskRow.execution_lease_until || 0) > claimedAt) {
        return { status: "ignored", reason: "task_execution_lease_active" };
      }
      if (taskRow.status === "submitted" && Number(taskRow.execution_attempts || 0) >= maxExecutionAttempts) {
        const failedAt = now();
        await db.batch([
          db.prepare("UPDATE a2a_tasks SET status='failed',error_json=?,updated_at=?,completed_at=?,execution_lease_until=NULL,execution_lease_token=NULL WHERE tenant_id=? AND id=? AND status='submitted' AND execution_attempts>=?")
            .bind(JSON.stringify({ code: "task_execution_attempts_exhausted", message: "Task execution attempt limit reached" }), failedAt, failedAt, tenantId, taskId, maxExecutionAttempts),
          db.prepare("UPDATE task_outbox SET status='dead',lease_until=NULL,lease_token=NULL,last_error_code='task_execution_attempts_exhausted',updated_at=? WHERE tenant_id=? AND task_id=? AND status!='dead' AND EXISTS (SELECT 1 FROM a2a_tasks WHERE tenant_id=? AND id=? AND status='failed' AND json_extract(error_json,'$.code')='task_execution_attempts_exhausted')")
            .bind(failedAt, tenantId, taskId, tenantId, taskId),
        ]);
        return { status: "failed", error: { code: "task_execution_attempts_exhausted", message: "Task execution attempt limit reached" } };
      }
      if (!["submitted", "working"].includes(taskRow.status)) {
        return { status: "ignored", reason: "task_state_not_executable" };
      }
      const claim = await db.prepare(
        "UPDATE a2a_tasks SET status='working',execution_attempts=execution_attempts+1,execution_lease_until=?,execution_lease_token=lower(hex(randomblob(16))),updated_at=? WHERE tenant_id=? AND id=? AND execution_attempts<? AND (status='submitted' OR (status='working' AND execution_lease_until<=?)) RETURNING execution_lease_token,execution_attempts"
      ).bind(claimedAt + leaseSeconds, claimedAt, tenantId, taskId, maxExecutionAttempts, claimedAt).first();
      if (!claim?.execution_lease_token) return { status: "ignored", reason: "task_claim_race_or_attempt_limit" };
      const leaseToken = claim.execution_lease_token;
      const fence = " AND execution_lease_token=?";
      const failTask = async (error, retryable) => {
        const failedAt = now();
        const nextStatus = error.code === "task_cancelled" ? "canceled" : retryable ? "submitted" : "failed";
        const saved = await db.prepare(
          "UPDATE a2a_tasks SET status=?,error_json=?,updated_at=?,completed_at=?,execution_lease_until=NULL,execution_lease_token=NULL WHERE tenant_id=? AND id=? AND status='working'" + fence
        ).bind(nextStatus, JSON.stringify({
          code: error.code || "agent_execution_failed",
          message: error.message || "Agent execution failed",
        }), failedAt, retryable ? null : failedAt, tenantId, taskId, leaseToken).run();
        if (nextStatus === "canceled" && Number(saved.meta?.changes || 0) === 1) {
          await db.prepare("UPDATE task_outbox SET status='dead',lease_until=NULL,lease_token=NULL,last_error_code='task_cancelled',updated_at=? WHERE tenant_id=? AND task_id=? AND status!='dead'")
            .bind(failedAt, tenantId, taskId).run();
        }
      };
      const cancellationController = new AbortController();
      let monitoringCancellation = true;
      const cancellationMonitor = (async () => {
        while (monitoringCancellation && !cancellationController.signal.aborted) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          if (!monitoringCancellation) break;
          try {
            const state = await db.prepare(
              "SELECT cancel_requested_at FROM a2a_tasks WHERE tenant_id=? AND id=? AND status='working' AND execution_lease_token=? LIMIT 1"
            ).bind(tenantId, taskId, leaseToken).first();
            if (state?.cancel_requested_at !== null && state?.cancel_requested_at !== undefined) {
              cancellationController.abort();
              break;
            }
          } catch {
            // A transient cancellation-read failure must not abort otherwise healthy work.
          }
        }
      })();
      try {
        let task;
        try { task = JSON.parse(taskRow.task_json); } catch {
          throw executionError("task_payload_invalid", "Stored task payload is invalid");
        }
        const agent = taskRow.target_agent_id ? await db.prepare(
          "SELECT id,tenant_id,protocol,endpoint,status FROM agents WHERE tenant_id=? AND id=? LIMIT 1"
        ).bind(tenantId, taskRow.target_agent_id).first() : null;
        if (!agent || agent.status !== "active") {
          throw executionError("target_agent_unavailable", "Target Agent is not active", true);
        }
        const adapter = adapterMap.get(agent.protocol);
        if (!adapter) {
          throw executionError("agent_protocol_unsupported", "No execution adapter is registered for " + agent.protocol);
        }
        if (taskRow.cancel_requested_at !== null && taskRow.cancel_requested_at !== undefined) {
          throw executionError("task_cancelled", "Task cancellation requested");
        }
        const result = await adapter.execute({
          agent, task, taskId, contextId: taskRow.context_id, tenantId,
          signal: cancellationController.signal,
        });
        const cancellation = await db.prepare(
          "SELECT cancel_requested_at FROM a2a_tasks WHERE tenant_id=? AND id=? AND status='working' AND execution_lease_token=? LIMIT 1"
        ).bind(tenantId, taskId, leaseToken).first();
        if (cancellation?.cancel_requested_at !== null && cancellation?.cancel_requested_at !== undefined) {
          throw executionError("task_cancelled", "Task cancellation requested");
        }
        const encoded = JSON.stringify(result === undefined ? null : result);
        if (new TextEncoder().encode(encoded).byteLength > MAX_RESULT_BYTES) {
          throw executionError("agent_result_too_large", "Agent result exceeds 96 KiB");
        }
        const completedAt = now();
        const saved = await db.prepare(
          "UPDATE a2a_tasks SET status='completed',result_json=?,error_json=NULL,updated_at=?,completed_at=?,execution_lease_until=NULL,execution_lease_token=NULL WHERE tenant_id=? AND id=? AND status='working' AND cancel_requested_at IS NULL" + fence
        ).bind(encoded, completedAt, completedAt, tenantId, taskId, leaseToken).run();
        if (Number(saved.meta?.changes || 0) === 1) {
          return { status: "completed", result: result === undefined ? null : result };
        }
        const latest = await db.prepare(
          "SELECT cancel_requested_at FROM a2a_tasks WHERE tenant_id=? AND id=? AND status='working' AND execution_lease_token=? LIMIT 1"
        ).bind(tenantId, taskId, leaseToken).first();
        if (latest?.cancel_requested_at !== null && latest?.cancel_requested_at !== undefined) {
          const canceled = executionError("task_cancelled", "Task cancellation requested");
          await failTask(canceled, false);
          return { status: "canceled", reason: "task_cancelled" };
        }
        return { status: "ignored", reason: "task_lease_lost" };
      } catch (error) {
        const failure = cancellationController.signal.aborted
          ? executionError("task_cancelled", "Task cancellation requested")
          : error;
        await failTask(failure, failure.retryable === true);
        if (failure.retryable === true) throw failure;
        if (failure.code === "task_cancelled") return { status: "canceled", reason: "task_cancelled" };
        return { status: "failed", error: { code: failure.code || "agent_execution_failed", message: failure.message || "Agent execution failed" } };
      } finally {
        monitoringCancellation = false;
        await cancellationMonitor;
      }
    },
  };
}

export async function handleTaskExecutionRequest(request, env) {
  if (request.method !== "POST" || request.headers.get("x-a2a-internal") !== "task-queue") {
    return new Response(JSON.stringify({ error: "not_found" }), {
      status: 404, headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }
  if (!env.A2A_HUB_DB) {
    return new Response(JSON.stringify({ error: "database_unavailable" }), { status: 503 });
  }
  let body;
  try { body = await request.json(); } catch {
    return new Response(JSON.stringify({ error: "invalid_json" }), { status: 400 });
  }
  const tenantId = request.headers.get("x-a2a-tenant-id");
  const taskId = request.headers.get("x-a2a-task-id");
  if (!tenantId || !taskId || body.tenantId !== tenantId || body.taskId !== taskId) {
    return new Response(JSON.stringify({ error: "task_identity_mismatch" }), { status: 400 });
  }
  try {
    const runtime = createTaskRuntime({
      db: env.A2A_HUB_DB,
      adapters: env.TASK_ADAPTERS || [createHttpJsonAdapter(), createA2AJsonRpcAdapter()],
    });
    const outcome = await runtime.execute({ tenantId, taskId });
    return new Response(JSON.stringify(outcome), {
      status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  } catch (error) {
    return new Response(JSON.stringify({ error: error.code || "task_execution_retryable" }), {
      status: error.retryable ? 503 : 500,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }
}

export { MAX_RESULT_BYTES, PROTOCOL };
