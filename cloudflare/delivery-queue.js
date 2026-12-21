const MAX_BATCH = 100;
const MAX_ATTEMPTS = 12;
const MAX_BACKOFF_SECONDS = 3600;

async function releaseResponseBody(response) {
  try { await response.body?.cancel(); } catch { /* response cleanup must not change queue disposition */ }
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function requiredString(value, name, max = 256) {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new TypeError(`${name} must be a non-empty string (max ${max})`);
  }
  return value.trim();
}

export async function enqueueDelivery(db, input, now = Math.floor(Date.now() / 1000)) {
  if (!Number.isSafeInteger(now) || now < 0 || now > Number.MAX_SAFE_INTEGER - MAX_BACKOFF_SECONDS) throw new RangeError("now is invalid or retry time would exceed the safe integer range");
  const tenantId = requiredString(input.tenantId, "tenantId");
  const messageId = requiredString(input.messageId, "messageId");
  const payload = input.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new TypeError("payload must be an object");
  }
  let encoded;
  try { encoded = JSON.stringify(payload); } catch { throw new TypeError("payload must be JSON serializable"); }
  if (typeof encoded !== "string") throw new TypeError("payload must serialize to a JSON object");
  let normalized;
  try { normalized = JSON.parse(encoded); } catch { throw new TypeError("payload must serialize to valid JSON"); }
  if (!normalized || typeof normalized !== "object" || Array.isArray(normalized)) throw new TypeError("payload must serialize to a JSON object");
  if (new TextEncoder().encode(encoded).byteLength > 256 * 1024) throw new RangeError("payload exceeds 256 KiB");
  const outboxId = input.outboxId == null ? crypto.randomUUID() : requiredString(input.outboxId, "outboxId", 128);
  await db.prepare(
    "INSERT INTO delivery_outbox(id, tenant_id, message_id, payload_json, status, attempts, next_attempt_at, created_at, updated_at) VALUES(?,?,?,?, 'pending', 0, ?, ?, ?) ON CONFLICT(tenant_id, message_id) DO NOTHING"
  ).bind(outboxId, tenantId, messageId, encoded, now, now, now).run();
  const persisted = await db.prepare(
    "SELECT id, payload_json, status FROM delivery_outbox WHERE tenant_id=? AND message_id=? LIMIT 1"
  ).bind(tenantId, messageId).first();
  if (!persisted) throw new Error("outbox persistence failed");
  if (persisted.payload_json !== encoded) {
    const error = new Error("idempotency key reused with different delivery payload");
    error.code = "idempotency_conflict";
    throw error;
  }
  return { outboxId: persisted.id, tenantId, messageId, status: persisted.status };
}

export async function dispatchOutbox(db, queue, { now = Math.floor(Date.now() / 1000), limit = 50 } = {}) {
  if (!Number.isSafeInteger(now) || now < 0 || now > Number.MAX_SAFE_INTEGER - MAX_BACKOFF_SECONDS) throw new RangeError("now is invalid or lease/retry time would exceed the safe integer range");
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_BATCH) {
    throw new RangeError(`limit must be between 1 and ${MAX_BATCH}`);
  }
  const leaseUntil = now + 120;
  const rows = await db.prepare(
    "UPDATE delivery_outbox SET status='dispatching', attempts=attempts+1, lease_until=?, lease_token=lower(hex(randomblob(16))), updated_at=? WHERE id IN (SELECT id FROM delivery_outbox WHERE (status='pending' AND next_attempt_at<=?) OR (status='dispatching' AND lease_until<=?) ORDER BY created_at, id LIMIT ?) RETURNING id, tenant_id, message_id, payload_json, attempts, lease_token"
  ).bind(leaseUntil, now, now, now, limit).all();
  const results = [];
  for (const row of rows.results || []) {
    try {
      await queue.send({
        outboxId: row.id,
        tenantId: row.tenant_id,
        messageId: row.message_id,
        payload: JSON.parse(row.payload_json),
      });
      const finalized = await db.prepare(
        "UPDATE delivery_outbox SET status='dispatched', dispatched_at=?, updated_at=?, lease_until=NULL, lease_token=NULL, last_error_code=NULL WHERE id=? AND status='dispatching' AND lease_token=?"
      ).bind(now, now, row.id, row.lease_token).run();
      results.push({ id: row.id, status: Number(finalized.meta?.changes || 0) === 1 ? "dispatched" : "lease_lost" });
    } catch (error) {
      const attempts = Number(row.attempts || 0);
      const dead = attempts >= MAX_ATTEMPTS;
      const delay = Math.min(2 ** Math.min(attempts, 10), MAX_BACKOFF_SECONDS);
      const code = error?.name === "TypeError" ? "queue_send_type_error" : "queue_send_failed";
      const finalized = await db.prepare(
        "UPDATE delivery_outbox SET status=?, attempts=?, next_attempt_at=?, lease_until=NULL, lease_token=NULL, last_error_code=?, updated_at=? WHERE id=? AND status='dispatching' AND lease_token=?"
      ).bind(dead ? "dead" : "pending", attempts, now + delay, code, now, row.id, row.lease_token).run();
      results.push(Number(finalized.meta?.changes || 0) === 1
        ? { id: row.id, status: dead ? "dead" : "retry", retryAt: now + delay, errorCode: code }
        : { id: row.id, status: "lease_lost" });
    }
  }
  return { scanned: (rows.results || []).length, results };
}

const TERMINAL_MESSAGE_STATUSES = new Set(["delivered", "failed", "cancelled"]);

async function beginDeliveryAttempt(db, payload, attemptNo, now) {
  const tenantId = requiredString(payload?.tenantId, "tenantId");
  const messageId = requiredString(payload?.messageId, "messageId");
  const message = await db.prepare(
    "SELECT status FROM messages WHERE tenant_id=? AND id=? LIMIT 1"
  ).bind(tenantId, messageId).first();
  if (!message) return { terminal: true, reason: "message_missing" };
  if (TERMINAL_MESSAGE_STATUSES.has(message.status)) return { terminal: true, reason: "message_terminal" };

  const attemptId = crypto.randomUUID();
  await db.prepare(
    "INSERT OR IGNORE INTO delivery_attempts(id,tenant_id,message_id,attempt_no,status,created_at) SELECT ?,tenant_id,id,?,'started',? FROM messages WHERE tenant_id=? AND id=? AND status IN ('accepted','queued')"
  ).bind(attemptId, attemptNo, now, tenantId, messageId).run();
  const attempt = await db.prepare(
    "SELECT status FROM delivery_attempts WHERE tenant_id=? AND message_id=? AND attempt_no=? LIMIT 1"
  ).bind(tenantId, messageId, attemptNo).first();
  if (attempt?.status === "succeeded" || attempt?.status === "permanent_failure") {
    return { terminal: true, reason: "attempt_terminal" };
  }
  if (!attempt) throw new Error("delivery_attempt_persistence_failed");
  if (attempt.status === "retryable_failure") {
    await db.prepare(
      "UPDATE delivery_attempts SET status='started',error_code=NULL,finished_at=NULL WHERE tenant_id=? AND message_id=? AND attempt_no=? AND status='retryable_failure'"
    ).bind(tenantId, messageId, attemptNo).run();
  }
  return { terminal: false, tenantId, messageId, attemptNo };
}

async function finishDeliveryAttempt(db, attempt, outcome, now, errorCode = null) {
  const status = outcome === "succeeded" ? "succeeded"
    : outcome === "permanent_failure" ? "permanent_failure" : "retryable_failure";
  const statements = [
    db.prepare(
      "UPDATE delivery_attempts SET status=?,error_code=?,finished_at=? WHERE tenant_id=? AND message_id=? AND attempt_no=? AND status='started'"
    ).bind(status, errorCode, now, attempt.tenantId, attempt.messageId, attempt.attemptNo),
  ];
  if (status === "succeeded") {
    statements.push(db.prepare(
      "UPDATE messages SET status='delivered',updated_at=? WHERE tenant_id=? AND id=? AND status IN ('accepted','queued')"
    ).bind(now, attempt.tenantId, attempt.messageId));
  } else if (status === "permanent_failure") {
    statements.push(db.prepare(
      "UPDATE messages SET status='failed',updated_at=? WHERE tenant_id=? AND id=? AND status IN ('accepted','queued')"
    ).bind(now, attempt.tenantId, attempt.messageId));
  }
  await db.batch(statements);
}

export async function handleDeliveryQueue(batch, env) {
  if (!env.A2A_HUB_DB || typeof env.A2A_HUB_DB.prepare !== "function" ||
      !env.DELIVERY_HANDLER || typeof env.DELIVERY_HANDLER.fetch !== "function") {
    for (const message of batch.messages) message.retry({ delaySeconds: 60 });
    return;
  }
  for (const message of batch.messages) {
    let attempt;
    try {
      const attemptNo = Math.max(1, Number.isSafeInteger(message.attempts) ? message.attempts : 1);
      attempt = await beginDeliveryAttempt(env.A2A_HUB_DB, message.body, attemptNo, Math.floor(Date.now() / 1000));
      if (attempt.terminal) {
        message.ack();
        continue;
      }
      const response = await env.DELIVERY_HANDLER.fetch(new Request("https://delivery.internal/v1/deliver", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-a2a-internal": "queue",
          "x-a2a-tenant-id": attempt.tenantId,
          "x-a2a-message-id": attempt.messageId,
          "idempotency-key": attempt.messageId,
        },
        body: JSON.stringify(message.body),
      }));
      const succeeded = response.ok;
      await releaseResponseBody(response);
      if (succeeded) {
        await finishDeliveryAttempt(env.A2A_HUB_DB, attempt, "succeeded", Math.floor(Date.now() / 1000));
        message.ack();
      } else {
        const permanent = response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 425 && response.status !== 429;
        await finishDeliveryAttempt(
          env.A2A_HUB_DB, attempt, permanent ? "permanent_failure" : "retryable_failure",
          Math.floor(Date.now() / 1000), "handler_http_" + response.status
        );
        if (permanent) message.ack();
        else message.retry({ delaySeconds: Math.min(2 ** Math.min(attemptNo, 10), MAX_BACKOFF_SECONDS) });
      }
    } catch (error) {
      let permanent = false;
      if (attempt && !attempt.terminal) {
        permanent = attempt.attemptNo >= MAX_ATTEMPTS;
        try {
          await finishDeliveryAttempt(
            env.A2A_HUB_DB, attempt,
            permanent ? "permanent_failure" : "retryable_failure",
            Math.floor(Date.now() / 1000),
            error?.name === "TypeError" ? "handler_type_error" : "handler_unavailable"
          );
        } catch { /* retry the Queue message if durable audit cannot be committed */ permanent = false; }
      }
      if (permanent) message.ack();
      else message.retry({ delaySeconds: Math.min(2 ** Math.min(message.attempts || 1, 10), MAX_BACKOFF_SECONDS) });
    }
  }
}

export async function outboxHealth(db, now = Math.floor(Date.now() / 1000)) {
  const row = await db.prepare(
    "SELECT SUM(CASE WHEN status IN ('pending','dispatching') THEN 1 ELSE 0 END) AS pending, SUM(CASE WHEN status='dead' THEN 1 ELSE 0 END) AS dead, MIN(CASE WHEN status='pending' THEN next_attempt_at END) AS next_due FROM delivery_outbox"
  ).first();
  return { pending: Number(row?.pending || 0), dead: Number(row?.dead || 0), nextDueAt: row?.next_due ?? null, checkedAt: now };
}

export { MAX_ATTEMPTS };
