import { prepareUsageReservation } from "./usage-metering.js";
import { MAX_ATTEMPTS, MAX_EXECUTION_ATTEMPTS } from "./task-queue.js";
const MAX_TASK_BYTES = 96 * 1024;
const TASK_STATUSES = new Set(["submitted", "working", "input_required", "completed", "failed", "canceled"]);
const TERMINAL = new Set(["completed", "failed", "canceled"]);

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}
function required(value, name, max = 128) {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new TypeError(name + " is invalid");
  return value.trim();
}
function decodeTask(row) {
  return {
    id: row.id, contextId: row.context_id, status: row.status,
    initiatorAgentId: row.initiator_agent_id, targetAgentId: row.target_agent_id,
    task: JSON.parse(row.task_json), result: row.result_json ? JSON.parse(row.result_json) : undefined,
    error: row.error_json ? JSON.parse(row.error_json) : undefined,
    createdAt: row.created_at, updatedAt: row.updated_at, completedAt: row.completed_at,
  };
}
const SELECT_TASK = "SELECT id,tenant_id,context_id,initiator_agent_id,target_agent_id,idempotency_key,status,task_json,result_json,error_json,created_at,updated_at,completed_at FROM a2a_tasks";

export async function submitTask(db, identity, input, now = Math.floor(Date.now() / 1000)) {
  const tenantId = required(identity?.tenantId, "tenantId");
  if (!(identity.scopes || []).some((s) => s === "*" || s === "tasks:write")) throw new Error("insufficient_scope");
  const contextId = required(input?.contextId, "contextId");
  const initiatorAgentId = required(input?.initiatorAgentId, "initiatorAgentId");
  const targetAgentId = input?.targetAgentId == null ? null : required(input.targetAgentId, "targetAgentId");
  const idempotencyKey = required(input?.idempotencyKey, "idempotencyKey");
  const task = input?.task;
  if (!task || typeof task !== "object" || Array.isArray(task)) throw new TypeError("task must be an object");
  const taskJson = JSON.stringify(task);
  if (new TextEncoder().encode(taskJson).byteLength > MAX_TASK_BYTES) throw new RangeError("task exceeds 96 KiB");
  const initiator = await db.prepare("SELECT id FROM agents WHERE tenant_id=? AND id=? AND status='active' LIMIT 1").bind(tenantId, initiatorAgentId).first();
  if (!initiator) throw new TypeError("initiator agent is not active in this tenant");
  if (targetAgentId) {
    const target = await db.prepare("SELECT id FROM agents WHERE tenant_id=? AND id=? AND status='active' LIMIT 1").bind(tenantId, targetAgentId).first();
    if (!target) throw new TypeError("target agent is not active in this tenant");
  }
  const id = crypto.randomUUID();
  const outboxId = crypto.randomUUID();
  const usageRequestId = "task:" + idempotencyKey;
  const usage = await prepareUsageReservation(db, {
    tenantId, apiKeyId: identity.keyId ?? null, agentId: initiatorAgentId,
    eventType: "task.submitted", units: 1, requestId: usageRequestId,
  }, now);
  await db.batch([
    usage.statement,
    db.prepare("INSERT OR IGNORE INTO a2a_tasks(id,tenant_id,context_id,initiator_agent_id,target_agent_id,idempotency_key,status,task_json,created_at,updated_at) SELECT ?,?,?,?,?,?,'submitted',?,?,? WHERE EXISTS (SELECT 1 FROM usage_events WHERE tenant_id=? AND request_id=? AND event_type=? AND units=? AND api_key_id IS ? AND agent_id IS ?)")
      .bind(id, tenantId, contextId, initiatorAgentId, targetAgentId, idempotencyKey, taskJson, now, now,
        tenantId, usageRequestId, usage.eventType, usage.units, usage.apiKeyId, usage.agentId),
    db.prepare("INSERT INTO task_outbox(id,tenant_id,task_id,payload_json,status,attempts,next_attempt_at,created_at,updated_at) SELECT ?,tenant_id,id,task_json,'pending',0,?,?,? FROM a2a_tasks WHERE tenant_id=? AND idempotency_key=? ON CONFLICT(tenant_id,task_id) DO NOTHING")
      .bind(outboxId, now, now, now, tenantId, idempotencyKey),
  ]);
  const row = await db.prepare(SELECT_TASK + " WHERE tenant_id=? AND idempotency_key=? LIMIT 1").bind(tenantId, idempotencyKey).first();
  if (!row) {
    const existingUsage = await db.prepare("SELECT id,units,event_type,api_key_id,agent_id FROM usage_events WHERE tenant_id=? AND request_id=? LIMIT 1")
      .bind(tenantId, usageRequestId).first();
    if (!existingUsage) {
      const error = new Error("monthly usage quota exceeded");
      error.code = "quota_exceeded";
      throw error;
    }
    const sameUsage = Number(existingUsage.units) === usage.units && existingUsage.event_type === usage.eventType &&
      (existingUsage.api_key_id ?? null) === usage.apiKeyId && (existingUsage.agent_id ?? null) === usage.agentId;
    if (!sameUsage) {
      const error = new Error("usage request id conflicts with another operation");
      error.code = "idempotency_conflict";
      throw error;
    }
    throw new Error("task persistence failed");
  }
  const replayed = row.id !== id;
  if (replayed && (row.task_json !== taskJson || row.context_id !== contextId ||
      row.initiator_agent_id !== initiatorAgentId || (row.target_agent_id ?? null) !== targetAgentId)) {
    const error = new Error("idempotency key reused with a different task request");
    error.code = "idempotency_conflict";
    throw error;
  }
  return { task: decodeTask(row), replayed };
}

export async function getTask(db, tenantId, id) {
  const row = await db.prepare(SELECT_TASK + " WHERE tenant_id=? AND id=? LIMIT 1").bind(required(tenantId, "tenantId"), required(id, "taskId")).first();
  return row ? decodeTask(row) : null;
}

export async function listTasks(db, tenantId, { contextId, status, createdSince, createdUntil, limit = 50, after = "" } = {}) {
  const tenant = required(tenantId, "tenantId");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError("limit must be between 1 and 100");
  if (status && !TASK_STATUSES.has(status)) throw new TypeError("status is invalid");
  if (createdSince !== undefined && (!Number.isSafeInteger(createdSince) || createdSince < 0)) throw new TypeError("createdSince is invalid");
  if (createdUntil !== undefined && (!Number.isSafeInteger(createdUntil) || createdUntil < 0)) throw new TypeError("createdUntil is invalid");
  if (createdSince !== undefined && createdUntil !== undefined && createdUntil <= createdSince) throw new RangeError("created time window is invalid");
  const normalizedContextId = contextId ? required(contextId, "contextId") : "";
  if (after && (typeof after !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(after))) {
    throw new TypeError("cursor is invalid");
  }

  const filters = ["tenant_id=?"];
  const filterArgs = [tenant];
  if (normalizedContextId) { filters.push("context_id=?"); filterArgs.push(normalizedContextId); }
  if (status) { filters.push("status=?"); filterArgs.push(status); }
  if (createdSince !== undefined) { filters.push("created_at>=?"); filterArgs.push(createdSince); }
  if (createdUntil !== undefined) { filters.push("created_at<?"); filterArgs.push(createdUntil); }

  let cursor = null;
  if (after) {
    cursor = await db.prepare(
      "SELECT id FROM a2a_tasks WHERE " + filters.join(" AND ") + " AND id=? LIMIT 1"
    ).bind(...filterArgs, after).first();
    if (!cursor) throw new TypeError("cursor is invalid for the current task filters");
  }

  const clauses = [...filters, "id>?"];
  const args = [...filterArgs, after, limit + 1];
  const result = await db.prepare(SELECT_TASK + " WHERE " + clauses.join(" AND ") + " ORDER BY id LIMIT ?").bind(...args).all();
  const rows = result.results || [];
  return { items: rows.slice(0, limit).map(decodeTask), nextCursor: rows.length > limit ? rows[limit - 1].id : null };
}

export async function cancelTask(db, tenantId, id, now = Math.floor(Date.now() / 1000)) {
  const result = await db.batch([
    db.prepare("UPDATE a2a_tasks SET status='canceled',updated_at=?,completed_at=? WHERE tenant_id=? AND id=? AND status NOT IN ('completed','failed','canceled') AND EXISTS (SELECT 1 FROM task_outbox WHERE tenant_id=? AND task_id=? AND status='pending')")
      .bind(now, now, tenantId, id, tenantId, id),
    db.prepare("UPDATE task_outbox SET status='dead',last_error_code='task_cancelled',lease_until=NULL,updated_at=? WHERE tenant_id=? AND task_id=? AND status='pending' AND EXISTS (SELECT 1 FROM a2a_tasks WHERE tenant_id=? AND id=? AND status='canceled')")
      .bind(now, tenantId, id, tenantId, id),
  ]);
  return Number(result?.[0]?.meta?.changes || 0) === 1;
}


export async function retryFailedTask(db, tenantId, id, now = Math.floor(Date.now() / 1000)) {
  const tenant = required(tenantId, "tenantId");
  const taskId = required(id, "taskId");
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("timestamp is invalid");
  const result = await db.batch([
    db.prepare(
      "UPDATE a2a_tasks SET status='submitted',error_json=NULL,updated_at=?,completed_at=NULL,execution_lease_until=NULL,execution_lease_token=NULL WHERE tenant_id=? AND id=? AND status='failed' AND execution_attempts<? AND EXISTS (SELECT 1 FROM task_outbox WHERE tenant_id=? AND task_id=? AND status='dead' AND attempts<? AND lease_token IS NULL AND lease_until IS NULL)"
    ).bind(now, tenant, taskId, MAX_EXECUTION_ATTEMPTS, tenant, taskId, MAX_ATTEMPTS),
    db.prepare(
      "UPDATE task_outbox SET status='pending',attempts=0,next_attempt_at=?,lease_until=NULL,lease_token=NULL,last_error_code=NULL,dispatched_at=NULL,updated_at=? WHERE tenant_id=? AND task_id=? AND status='dead' AND attempts<? AND lease_token IS NULL AND lease_until IS NULL AND EXISTS (SELECT 1 FROM a2a_tasks WHERE tenant_id=? AND id=? AND status='submitted' AND updated_at=?)"
    ).bind(now, now, tenant, taskId, MAX_ATTEMPTS, tenant, taskId, now),
  ]);
  return Number(result?.[0]?.meta?.changes || 0) === 1 && Number(result?.[1]?.meta?.changes || 0) === 1;
}

export async function handleA2ATaskRequest(request, db, identity) {
  if (!identity?.tenantId) return json({ error: "unauthorized" }, 401);
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, "");
  const scopes = identity.scopes || [];
  const has = (scope) => scopes.includes("*") || scopes.includes(scope);
  try {
    if (path === "/v1/a2a/tasks" && request.method === "POST") {
      if (!has("tasks:write")) return json({ error: "insufficient_scope" }, 403);
      const result = await submitTask(db, identity, await request.json());
      return json(result, result.replayed ? 200 : 202);
    }
    if (path === "/v1/a2a/tasks" && request.method === "GET") {
      if (!has("tasks:read")) return json({ error: "insufficient_scope" }, 403);
      const allowed = new Set(["contextId", "status", "createdSince", "createdUntil", "limit", "after"]);
      const keys = [...url.searchParams.keys()];
      if (keys.some((key) => !allowed.has(key)) ||
          [...allowed].some((key) => url.searchParams.getAll(key).length > 1) ||
          [...url.searchParams.entries()].some(([, value]) => value === "")) {
        return json({ error: "invalid_task_parameter" }, 400);
      }
      const parseTimestamp = (key) => {
        const raw = url.searchParams.get(key);
        if (raw === null) return undefined;
        if (!/^\d+$/.test(raw)) throw new TypeError(key + " must be an integer");
        const value = Number(raw);
        if (!Number.isSafeInteger(value)) throw new TypeError(key + " must be a safe integer");
        return value;
      };
      const createdSince = parseTimestamp("createdSince");
      const createdUntil = parseTimestamp("createdUntil");
      if (createdSince !== undefined && createdUntil !== undefined && createdUntil <= createdSince) return json({ error: "invalid_created_window" }, 400);
      const rawLimit = url.searchParams.get("limit");
      if (rawLimit !== null && !/^\d+$/.test(rawLimit)) return json({ error: "invalid_limit" }, 400);
      const limit = rawLimit === null ? 50 : Number(rawLimit);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return json({ error: "invalid_limit" }, 400);
      return json(await listTasks(db, identity.tenantId, {
        contextId: url.searchParams.get("contextId") ?? undefined,
        status: url.searchParams.get("status") ?? undefined,
        createdSince, createdUntil,
        limit, after: url.searchParams.get("after") ?? "",
      }));
    }
    const match = /^\/v1\/a2a\/tasks\/([^/]+)(?:\/(cancel|retry))?$/.exec(path);
    if (match && request.method === "GET" && !match[2]) {
      if (!has("tasks:read")) return json({ error: "insufficient_scope" }, 403);
      const task = await getTask(db, identity.tenantId, decodeURIComponent(match[1]));
      return task ? json({ task }) : json({ error: "task_not_found" }, 404);
    }
    if (match && request.method === "POST" && match[2] === "cancel") {
      if (!has("tasks:cancel")) return json({ error: "insufficient_scope" }, 403);
      return await cancelTask(db, identity.tenantId, decodeURIComponent(match[1]))
        ? json({ status: "canceled" }) : json({ error: "task_not_cancellable" }, 409);
    }
    if (match && request.method === "POST" && match[2] === "retry") {
      if (!has("tasks:write")) return json({ error: "insufficient_scope" }, 403);
      return await retryFailedTask(db, identity.tenantId, decodeURIComponent(match[1]))
        ? json({ status: "submitted" }, 202) : json({ error: "task_not_retryable" }, 409);
    }
    return json({ error: "not_found" }, 404);
  } catch (error) {
    if (error.code === "idempotency_conflict") return json({ error: "idempotency_conflict" }, 409);
    if (error.code === "quota_exceeded") return json({ error: "monthly_usage_quota_exceeded" }, 429);
    if (error.code === "tenant_inactive") return json({ error: "tenant_not_active" }, 403);
    if (error instanceof TypeError || error instanceof RangeError || error instanceof SyntaxError) return json({ error: "invalid_request", detail: error.message }, 400);
    if (error.message === "insufficient_scope") return json({ error: "insufficient_scope" }, 403);
    return json({ error: "task_service_unavailable" }, 503);
  }
}
