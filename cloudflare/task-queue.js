const MAX_BATCH = 100;
const MAX_ATTEMPTS = 12;
const MAX_BACKOFF_SECONDS = 3600;

function validateNow(now) {
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError("now is invalid");
}

function addSafeSeconds(now, seconds, field) {
  const value = now + seconds;
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${field} is invalid`);
  return value;
}

async function releaseResponseBody(response) {
  try { await response.body?.cancel(); } catch { /* response cleanup must not change queue disposition */ }
}

export async function dispatchTaskOutbox(db, queue, { now = Math.floor(Date.now() / 1000), limit = 50 } = {}) {
  validateNow(now);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_BATCH) throw new RangeError("limit must be between 1 and 100");
  const leaseUntil = addSafeSeconds(now, 120, "lease timestamp");
  // Validate the largest possible retry horizon before claiming rows or sending externally.
  addSafeSeconds(now, MAX_BACKOFF_SECONDS, "retry timestamp");
  const claimed = await db.prepare(
    "UPDATE task_outbox SET status='dispatching',attempts=attempts+1,lease_until=?,lease_token=lower(hex(randomblob(16))),updated_at=? WHERE id IN (SELECT id FROM task_outbox WHERE (status='pending' AND next_attempt_at<=?) OR (status='dispatching' AND lease_until<=?) ORDER BY created_at,id LIMIT ?) RETURNING id,tenant_id,task_id,payload_json,attempts,lease_token"
  ).bind(leaseUntil, now, now, now, limit).all();
  const results = [];
  for (const row of claimed.results || []) {
    try {
      await queue.send({ outboxId: row.id, tenantId: row.tenant_id, taskId: row.task_id, payload: JSON.parse(row.payload_json) });
      const finalized = await db.prepare(
        "UPDATE task_outbox SET status='dispatched',dispatched_at=?,updated_at=?,lease_until=NULL,lease_token=NULL,last_error_code=NULL WHERE id=? AND status='dispatching' AND lease_token=?"
      ).bind(now, now, row.id, row.lease_token).run();
      results.push({ id: row.id, status: Number(finalized.meta?.changes || 0) === 1 ? "dispatched" : "lease_lost" });
    } catch (error) {
      const attempts = Number(row.attempts || 0);
      const dead = attempts >= MAX_ATTEMPTS;
      const delay = Math.min(2 ** Math.min(attempts, 20), MAX_BACKOFF_SECONDS);
      const retryAt = addSafeSeconds(now, delay, "retry timestamp");
      const code = error?.name === "TypeError" ? "task_queue_send_type_error" : "task_queue_send_failed";
      const finalized = await db.prepare(
        "UPDATE task_outbox SET status=?,next_attempt_at=?,lease_until=NULL,lease_token=NULL,last_error_code=?,updated_at=? WHERE id=? AND status='dispatching' AND lease_token=?"
      ).bind(dead ? "dead" : "pending", retryAt, code, now, row.id, row.lease_token).run();
      results.push(Number(finalized.meta?.changes || 0) === 1
        ? { id: row.id, status: dead ? "dead" : "retry", retryAt, errorCode: code }
        : { id: row.id, status: "lease_lost" });
    }
  }
  return { scanned: (claimed.results || []).length, results };
}

export async function recoverStaleTaskExecutions(db, { now = Math.floor(Date.now() / 1000), limit = 50, maxExecutionAttempts = 8 } = {}) {
  validateNow(now);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_BATCH) throw new RangeError("limit must be between 1 and 100");
  if (!Number.isInteger(maxExecutionAttempts) || maxExecutionAttempts < 1 || maxExecutionAttempts > 32) {
    throw new RangeError("maxExecutionAttempts must be between 1 and 32");
  }
  const expired = await db.prepare(
    "UPDATE a2a_tasks SET status=CASE WHEN execution_attempts>=? THEN 'failed' ELSE 'submitted' END,error_json=json_object('code','task_execution_lease_expired','message','Task execution lease expired'),updated_at=?,completed_at=CASE WHEN execution_attempts>=? THEN ? ELSE NULL END,execution_lease_until=NULL,execution_lease_token=NULL WHERE id IN (SELECT id FROM a2a_tasks WHERE status='working' AND execution_lease_until<=? ORDER BY execution_lease_until,id LIMIT ?) RETURNING id,tenant_id,status,execution_attempts"
  ).bind(maxExecutionAttempts, now, maxExecutionAttempts, now, now, limit).all();
  const rows = expired.results || [];
  if (rows.length === 0) return { scanned: 0, requeued: 0, exhausted: 0 };
  const results = await db.batch([
    db.prepare(
      "UPDATE task_outbox SET status='pending',attempts=0,next_attempt_at=?,lease_until=NULL,lease_token=NULL,last_error_code='task_execution_lease_expired',updated_at=? WHERE status IN ('dispatched','dead') AND task_id IN (SELECT id FROM a2a_tasks WHERE status='submitted' AND updated_at=? AND json_extract(error_json,'$.code')='task_execution_lease_expired')"
    ).bind(now, now, now),
    db.prepare(
      "UPDATE task_outbox SET status='dead',lease_until=NULL,lease_token=NULL,last_error_code='task_execution_attempts_exhausted',updated_at=? WHERE task_id IN (SELECT id FROM a2a_tasks WHERE status='failed' AND updated_at=? AND json_extract(error_json,'$.code')='task_execution_lease_expired') AND status!='dead'"
    ).bind(now, now),
  ]);
  return {
    scanned: rows.length,
    requeued: Number(results?.[0]?.meta?.changes || 0),
    exhausted: Number(results?.[1]?.meta?.changes || 0),
  };
}

export async function handleTaskQueue(batch, env) {
  if (!env.TASK_HANDLER || typeof env.TASK_HANDLER.fetch !== "function") {
    for (const message of batch.messages) message.retry({ delaySeconds: 60 });
    return;
  }
  for (const message of batch.messages) {
    try {
      const response = await env.TASK_HANDLER.fetch(new Request("https://task.internal/v1/internal/tasks/execute", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-a2a-internal": "task-queue",
          "x-a2a-tenant-id": String(message.body?.tenantId || ""),
          "x-a2a-task-id": String(message.body?.taskId || ""),
          "x-a2a-outbox-id": String(message.body?.outboxId || ""),
        },
        body: JSON.stringify(message.body),
      }));
      const succeeded = response.ok;
      await releaseResponseBody(response);
      if (succeeded) message.ack();
      else message.retry({ delaySeconds: Math.min(2 ** Math.min(message.attempts || 1, 20), MAX_BACKOFF_SECONDS) });
    } catch {
      message.retry({ delaySeconds: Math.min(2 ** Math.min(message.attempts || 1, 20), MAX_BACKOFF_SECONDS) });
    }
  }
}

export { MAX_ATTEMPTS, MAX_BACKOFF_SECONDS };
