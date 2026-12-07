const MAX_BATCH = 100;
const MAX_ATTEMPTS = 12;
const MAX_BACKOFF_SECONDS = 3600;

async function releaseResponseBody(response) {
  try { await response.body?.cancel(); } catch { /* response cleanup must not change queue disposition */ }
}

export async function dispatchTaskOutbox(db, queue, { now = Math.floor(Date.now() / 1000), limit = 50 } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_BATCH) throw new RangeError("limit must be between 1 and 100");
  const leaseUntil = now + 120;
  const claimed = await db.prepare(
    "UPDATE task_outbox SET status='dispatching',attempts=attempts+1,lease_until=?,updated_at=? WHERE id IN (SELECT id FROM task_outbox WHERE (status='pending' AND next_attempt_at<=?) OR (status='dispatching' AND lease_until<=?) ORDER BY created_at,id LIMIT ?) RETURNING id,tenant_id,task_id,payload_json,attempts"
  ).bind(leaseUntil, now, now, now, limit).all();
  const results = [];
  for (const row of claimed.results || []) {
    try {
      await queue.send({ outboxId: row.id, tenantId: row.tenant_id, taskId: row.task_id, payload: JSON.parse(row.payload_json) });
      await db.prepare(
        "UPDATE task_outbox SET status='dispatched',dispatched_at=?,updated_at=?,lease_until=NULL,last_error_code=NULL WHERE id=? AND status='dispatching'"
      ).bind(now, now, row.id).run();
      results.push({ id: row.id, status: "dispatched" });
    } catch (error) {
      const attempts = Number(row.attempts || 0);
      const dead = attempts >= MAX_ATTEMPTS;
      const delay = Math.min(2 ** Math.min(attempts, 20), MAX_BACKOFF_SECONDS);
      const code = error?.name === "TypeError" ? "task_queue_send_type_error" : "task_queue_send_failed";
      await db.prepare(
        "UPDATE task_outbox SET status=?,next_attempt_at=?,lease_until=NULL,last_error_code=?,updated_at=? WHERE id=? AND status='dispatching'"
      ).bind(dead ? "dead" : "pending", now + delay, code, now, row.id).run();
      results.push({ id: row.id, status: dead ? "dead" : "retry", retryAt: now + delay, errorCode: code });
    }
  }
  return { scanned: (claimed.results || []).length, results };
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
        headers: { "content-type": "application/json", "x-a2a-internal": "task-queue" },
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
