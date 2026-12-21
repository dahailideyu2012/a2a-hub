const LANES = new Set([
  "agent_interconnect",
  "security_permissions",
  "billing_operations",
  "platform_operations",
  "quality_infrastructure",
]);
const TASK_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;
const OWNER = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,95}$/;
const MAX_CLAIM = 50;
const MAX_LEASE_SECONDS = 900;
const MAX_BACKOFF_SECONDS = 3600;

function validateNow(now) {
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError("now is invalid");
}
function addSafeSeconds(now, seconds, field) {
  const value = now + seconds;
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${field} is invalid`);
  return value;
}
function serializeTaskPayload(payload) {
  let payloadJson;
  try {
    payloadJson = JSON.stringify(payload);
  } catch {
    throw new TypeError("payload must be JSON-serializable");
  }
  if (typeof payloadJson !== "string") throw new TypeError("payload must serialize to an object");
  let normalized;
  try {
    normalized = JSON.parse(payloadJson);
  } catch {
    throw new TypeError("payload must be JSON-serializable");
  }
  if (!normalized || typeof normalized !== "object" || Array.isArray(normalized)) {
    throw new TypeError("payload must serialize to an object");
  }
  if (new TextEncoder().encode(payloadJson).byteLength > 16384) throw new RangeError("payload is too large");
  return payloadJson;
}

function validateTask(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("task is required");
  if (typeof input.taskKey !== "string" || !TASK_KEY.test(input.taskKey)) throw new TypeError("taskKey is invalid");
  if (!LANES.has(input.lane)) throw new TypeError("lane is invalid");
  if (typeof input.title !== "string" || !input.title.trim() || input.title.length > 200) throw new TypeError("title is invalid");
  if (input.description !== undefined && (typeof input.description !== "string" || input.description.length > 8000)) throw new TypeError("description is invalid");
  if (input.priority !== undefined && (!Number.isInteger(input.priority) || input.priority < 0 || input.priority > 100)) throw new RangeError("priority is invalid");
  if (input.maxAttempts !== undefined && (!Number.isInteger(input.maxAttempts) || input.maxAttempts < 1 || input.maxAttempts > 12)) throw new RangeError("maxAttempts is invalid");
  const dependencies = input.dependencies ?? [];
  if (!Array.isArray(dependencies) || dependencies.length > 50 || dependencies.some((key) => typeof key !== "string" || !TASK_KEY.test(key))) {
    throw new TypeError("dependencies are invalid");
  }
  if (new Set(dependencies).size !== dependencies.length || dependencies.includes(input.taskKey)) throw new TypeError("dependencies must be unique and cannot include the task itself");
  const payload = input.payload ?? {};
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new TypeError("payload must be an object");
  const payloadJson = serializeTaskPayload(payload);
  return { ...input, dependencies, payloadJson };
}

function validateLaneControl(lane, paused, reason) {
  if (!LANES.has(lane)) throw new TypeError("lane is invalid");
  if (typeof paused !== "boolean") throw new TypeError("paused must be boolean");
  if (typeof reason !== "string" || reason.length > 240 || /[\u0000-\u001f\u007f]/.test(reason)) {
    throw new RangeError("reason is invalid");
  }
  return paused ? reason.trim() : "";
}

export async function setAutomationLanePaused(db, lane, paused, {
  now = Math.floor(Date.now() / 1000), reason = "",
} = {}) {
  validateNow(now);
  const safeReason = validateLaneControl(lane, paused, reason);
  const row = await db.prepare(
    "INSERT INTO automation_lane_controls(lane,is_paused,reason,updated_at) VALUES(?,?,?,?) " +
    "ON CONFLICT(lane) DO UPDATE SET is_paused=excluded.is_paused,reason=excluded.reason,updated_at=excluded.updated_at " +
    "RETURNING lane,is_paused,reason,updated_at"
  ).bind(lane, paused ? 1 : 0, safeReason, now).first();
  return {
    lane,
    paused: Boolean(row ? row.is_paused : paused),
    reason: row ? row.reason : safeReason,
    updatedAt: row ? row.updated_at : now,
  };
}

export async function getAutomationLaneControls(db) {
  const rows = await db.prepare(
    "SELECT lane,is_paused,reason,updated_at FROM automation_lane_controls ORDER BY lane"
  ).all();
  return (rows.results || []).map((row) => ({
    lane: row.lane,
    paused: Boolean(row.is_paused),
    reason: row.reason,
    updatedAt: row.updated_at,
  }));
}

export async function createAutomationTask(db, input, { now = Math.floor(Date.now() / 1000), id = crypto.randomUUID() } = {}) {
  validateNow(now);
  const task = validateTask(input);
  if (typeof id !== "string" || !TASK_KEY.test(id)) throw new TypeError("id is invalid");
  const existing = await db.prepare(
    "SELECT status FROM automation_tasks WHERE task_key=?"
  ).bind(task.taskKey).first();
  if (existing) return { created: false, taskKey: task.taskKey, status: existing.status };
  if (task.dependencies.length) {
    const found = await db.prepare(
      "SELECT task_key FROM automation_tasks WHERE task_key IN (SELECT value FROM json_each(?))"
    ).bind(JSON.stringify(task.dependencies)).all();
    const keys = new Set((found.results || []).map((row) => row.task_key));
    const missing = task.dependencies.filter((key) => !keys.has(key));
    if (missing.length) throw new Error("unknown_task_dependencies");
  }
  const status = task.dependencies.length ? "blocked" : "ready";
  const result = await db.prepare(
    "INSERT INTO automation_tasks(id,task_key,lane,title,description,status,priority,dependency_keys_json,payload_json,max_attempts,available_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(task_key) DO NOTHING"
  ).bind(
    id, task.taskKey, task.lane, task.title.trim(), task.description || "", status,
    task.priority ?? 50, JSON.stringify(task.dependencies), task.payloadJson,
    task.maxAttempts ?? 3, now, now, now,
  ).run();
  if (Number(result.meta?.changes || 0) === 1) return { created: true, taskKey: task.taskKey, status };
  const current = await db.prepare(
    "SELECT status FROM automation_tasks WHERE task_key=?"
  ).bind(task.taskKey).first();
  return { created: false, taskKey: task.taskKey, status: current?.status || status };
}

export async function refreshBlockedAutomationTasks(db, now = Math.floor(Date.now() / 1000), limit = 100) {
  validateNow(now);
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new RangeError("limit is invalid");
  const result = await db.prepare(
    "UPDATE automation_tasks SET status='ready',available_at=?,updated_at=? WHERE id IN (SELECT t.id FROM automation_tasks t WHERE t.status='blocked' AND NOT EXISTS (SELECT 1 FROM json_each(t.dependency_keys_json) d LEFT JOIN automation_tasks dep ON dep.task_key=d.value WHERE dep.id IS NULL OR dep.status!='completed') ORDER BY t.priority DESC,t.created_at,t.id LIMIT ?)"
  ).bind(now, now, limit).run();
  return Number(result.meta?.changes || 0);
}

export async function cancelPendingAutomationTask(db, taskKey, now = Math.floor(Date.now() / 1000)) {
  validateNow(now);
  if (!TASK_KEY.test(taskKey || "")) throw new TypeError("taskKey is invalid");
  const result = await db.prepare(
    "UPDATE automation_tasks SET status='cancelled',updated_at=? WHERE task_key=? AND status IN ('ready','blocked')"
  ).bind(now, taskKey).run();
  if (Number(result.meta?.changes || 0) === 1) return { cancelled: true, status: "cancelled" };
  const current = await db.prepare(
    "SELECT status FROM automation_tasks WHERE task_key=?"
  ).bind(taskKey).first();
  return { cancelled: false, status: current?.status || "not_found" };
}

export async function recoverExpiredAutomationLeases(db, now = Math.floor(Date.now() / 1000), limit = 100) {
  validateNow(now);
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new RangeError("limit is invalid");
  const result = await db.prepare(
    "UPDATE automation_tasks SET status=CASE WHEN attempt_count>=max_attempts THEN 'failed' ELSE 'ready' END,available_at=?,lease_owner=NULL,lease_token=NULL,lease_expires_at=NULL,last_error_code='scheduler_lease_expired',updated_at=? WHERE id IN (SELECT id FROM automation_tasks WHERE status='leased' AND lease_expires_at<=? ORDER BY lease_expires_at,id LIMIT ?)"
  ).bind(now, now, now, limit).run();
  return Number(result.meta?.changes || 0);
}

export async function claimReadyAutomationTasks(db, owner, {
  now = Math.floor(Date.now() / 1000), limit = 10, leaseSeconds = 120, lane = null,
} = {}) {
  validateNow(now);
  if (typeof owner !== "string" || !OWNER.test(owner)) throw new TypeError("owner is invalid");
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_CLAIM) throw new RangeError("limit is invalid");
  if (!Number.isInteger(leaseSeconds) || leaseSeconds < 15 || leaseSeconds > MAX_LEASE_SECONDS) throw new RangeError("leaseSeconds is invalid");
  if (lane !== null && !LANES.has(lane)) throw new TypeError("lane is invalid");
  const leaseExpiresAt = addSafeSeconds(now, leaseSeconds, "lease expiry");
  const rows = await db.prepare(
    "UPDATE automation_tasks SET status='leased',attempt_count=attempt_count+1,lease_owner=?,lease_token=lower(hex(randomblob(16))),lease_expires_at=?,updated_at=? WHERE id IN (SELECT t.id FROM automation_tasks t WHERE t.status='ready' AND t.available_at<=? AND (? IS NULL OR t.lane=?) AND NOT EXISTS (SELECT 1 FROM automation_lane_controls control WHERE control.lane=t.lane AND control.is_paused=1) AND NOT EXISTS (SELECT 1 FROM json_each(t.dependency_keys_json) d LEFT JOIN automation_tasks dep ON dep.task_key=d.value WHERE dep.id IS NULL OR dep.status!='completed') ORDER BY t.priority DESC,t.created_at,t.id LIMIT ?) RETURNING id,task_key,lane,title,description,priority,payload_json,attempt_count,max_attempts,lease_token,lease_expires_at"
  ).bind(owner, leaseExpiresAt, now, now, lane, lane, limit).all();
  return (rows.results || []).map((row) => ({
    id: row.id, taskKey: row.task_key, lane: row.lane, title: row.title,
    description: row.description, priority: row.priority,
    payload: JSON.parse(row.payload_json), attempt: row.attempt_count,
    maxAttempts: row.max_attempts, leaseToken: row.lease_token,
    leaseExpiresAt: row.lease_expires_at,
  }));
}

export async function renewAutomationTaskLease(db, taskKey, leaseToken, now = Math.floor(Date.now() / 1000), leaseSeconds = 120) {
  validateNow(now);
  if (!TASK_KEY.test(taskKey || "") || typeof leaseToken !== "string" || !/^[a-f0-9]{32}$/i.test(leaseToken)) throw new TypeError("lease identity is invalid");
  if (!Number.isInteger(leaseSeconds) || leaseSeconds < 15 || leaseSeconds > MAX_LEASE_SECONDS) throw new RangeError("leaseSeconds is invalid");
  const renewedUntil = addSafeSeconds(now, leaseSeconds, "lease expiry");
  const result = await db.prepare(
    "UPDATE automation_tasks SET lease_expires_at=MAX(lease_expires_at,?),updated_at=? WHERE task_key=? AND status='leased' AND lease_token=? AND lease_expires_at>?"
  ).bind(renewedUntil, now, taskKey, leaseToken, now).run();
  return Number(result.meta?.changes || 0) === 1;
}

export async function completeAutomationTask(db, taskKey, leaseToken, now = Math.floor(Date.now() / 1000)) {
  validateNow(now);
  if (!TASK_KEY.test(taskKey || "") || typeof leaseToken !== "string" || !/^[a-f0-9]{32}$/i.test(leaseToken)) throw new TypeError("lease identity is invalid");
  const result = await db.prepare(
    "UPDATE automation_tasks SET status='completed',completed_at=?,updated_at=?,lease_owner=NULL,lease_token=NULL,lease_expires_at=NULL,last_error_code=NULL WHERE task_key=? AND status='leased' AND lease_token=? AND lease_expires_at>?"
  ).bind(now, now, taskKey, leaseToken, now).run();
  return Number(result.meta?.changes || 0) === 1;
}

export async function failAutomationTask(db, taskKey, leaseToken, errorCode, now = Math.floor(Date.now() / 1000)) {
  validateNow(now);
  if (!TASK_KEY.test(taskKey || "") || typeof leaseToken !== "string" || !/^[a-f0-9]{32}$/i.test(leaseToken)) throw new TypeError("lease identity is invalid");
  const safeCode = typeof errorCode === "string" && /^[a-z0-9_:-]{1,80}$/i.test(errorCode) ? errorCode : "automation_task_failed";
  const retryAt = addSafeSeconds(now, MAX_BACKOFF_SECONDS, "retry timestamp");
  const row = await db.prepare(
    "UPDATE automation_tasks SET status=CASE WHEN attempt_count>=max_attempts THEN 'failed' ELSE 'ready' END,available_at=?,updated_at=?,lease_owner=NULL,lease_token=NULL,lease_expires_at=NULL,last_error_code=? WHERE task_key=? AND status='leased' AND lease_token=? AND lease_expires_at>? RETURNING status,attempt_count"
  ).bind(retryAt, now, safeCode, taskKey, leaseToken, now).first();
  if (!row) return { updated: false, status: "lease_lost" };
  return { updated: true, status: row.status, attempt: row.attempt_count, retryAt: row.status === "ready" ? retryAt : null };
}

export async function failBlockedAutomationTasksWithTerminalDependencies(db, now = Math.floor(Date.now() / 1000), limit = 100) {
  validateNow(now);
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new RangeError("limit is invalid");
  const result = await db.prepare(
    "WITH RECURSIVE dependency_chain(root_id,dependency_key) AS (" +
    "SELECT t.id,CAST(d.value AS TEXT) FROM automation_tasks t JOIN json_each(t.dependency_keys_json) d WHERE t.status='blocked' " +
    "UNION " +
    "SELECT chain.root_id,CAST(d.value AS TEXT) FROM dependency_chain chain " +
    "JOIN automation_tasks dep ON dep.task_key=chain.dependency_key AND dep.status='blocked' " +
    "JOIN json_each(dep.dependency_keys_json) d" +
    ") " +
    "UPDATE automation_tasks SET status='failed',last_error_code='dependency_terminal',updated_at=? " +
    "WHERE id IN (SELECT t.id FROM automation_tasks t WHERE t.status='blocked' " +
    "AND EXISTS (SELECT 1 FROM dependency_chain chain JOIN automation_tasks terminal " +
    "ON terminal.task_key=chain.dependency_key WHERE chain.root_id=t.id AND terminal.status IN ('failed','cancelled')) " +
    "ORDER BY t.priority DESC,t.created_at,t.id LIMIT ?)"
  ).bind(now, limit).run();
  return Number(result.meta?.changes || 0);
}

export async function getAutomationSchedulerSummary(db) {
  const rows = await db.prepare(
    "SELECT lane,status,COUNT(*) AS task_count FROM automation_tasks GROUP BY lane,status ORDER BY lane,status"
  ).all();
  return (rows.results || []).map((row) => ({ lane: row.lane, status: row.status, count: Number(row.task_count) }));
}

export async function getAutomationSchedulerHealth(db) {
  const rows = await db.prepare(
    "SELECT c.lane,COALESCE(c.is_paused,0) AS is_paused,COUNT(t.id) AS total_count," +
    "SUM(CASE WHEN t.status='ready' THEN 1 ELSE 0 END) AS ready_count," +
    "SUM(CASE WHEN t.status='blocked' THEN 1 ELSE 0 END) AS blocked_count," +
    "SUM(CASE WHEN t.status='leased' THEN 1 ELSE 0 END) AS leased_count," +
    "SUM(CASE WHEN t.status='completed' THEN 1 ELSE 0 END) AS completed_count," +
    "SUM(CASE WHEN t.status='failed' THEN 1 ELSE 0 END) AS failed_count," +
    "SUM(CASE WHEN t.status='cancelled' THEN 1 ELSE 0 END) AS cancelled_count," +
    "MIN(CASE WHEN t.status='ready' THEN t.created_at END) AS oldest_ready_created_at," +
    "MIN(CASE WHEN t.status='leased' THEN t.lease_expires_at END) AS earliest_lease_expires_at " +
    "FROM automation_lane_controls c LEFT JOIN automation_tasks t ON t.lane=c.lane " +
    "GROUP BY c.lane,c.is_paused ORDER BY c.lane"
  ).all();
  return (rows.results || []).map((row) => ({
    lane: row.lane,
    paused: Boolean(row.is_paused),
    total: Number(row.total_count || 0),
    ready: Number(row.ready_count || 0),
    blocked: Number(row.blocked_count || 0),
    leased: Number(row.leased_count || 0),
    completed: Number(row.completed_count || 0),
    failed: Number(row.failed_count || 0),
    cancelled: Number(row.cancelled_count || 0),
    oldestReadyCreatedAt: row.oldest_ready_created_at == null ? null : Number(row.oldest_ready_created_at),
    earliestLeaseExpiresAt: row.earliest_lease_expires_at == null ? null : Number(row.earliest_lease_expires_at),
  }));
}

export async function tickAutomationScheduler(db, now = Math.floor(Date.now() / 1000), {
  recoveryLimit = 100,
  terminalDependencyLimit = 100,
  promotionLimit = 100,
} = {}) {
  validateNow(now);
  for (const [name, value] of [
    ["recoveryLimit", recoveryLimit],
    ["terminalDependencyLimit", terminalDependencyLimit],
    ["promotionLimit", promotionLimit],
  ]) {
    if (!Number.isInteger(value) || value < 1 || value > 500) throw new RangeError(`${name} is invalid`);
  }
  const recovered = await recoverExpiredAutomationLeases(db, now, recoveryLimit);
  const failedBlocked = await failBlockedAutomationTasksWithTerminalDependencies(db, now, terminalDependencyLimit);
  const unblocked = await refreshBlockedAutomationTasks(db, now, promotionLimit);
  return { recovered, failedBlocked, unblocked };
}

export { LANES, MAX_BACKOFF_SECONDS };
