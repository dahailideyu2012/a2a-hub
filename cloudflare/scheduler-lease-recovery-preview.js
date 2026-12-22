const TASK_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;
const ROW_ID = /^[a-f0-9]{32}$/i;
const MAX_LIMIT = 100;

function parseCursor(cursor) {
  if (cursor === null || cursor === undefined) return null;
  if (typeof cursor !== "string" || cursor.length > 64) throw new TypeError("cursor is invalid");
  const match = /^(0|[1-9][0-9]{0,15}):([a-f0-9]{32})$/i.exec(cursor);
  if (!match) throw new TypeError("cursor is invalid");
  const expiresAt = Number(match[1]);
  if (!Number.isSafeInteger(expiresAt) || expiresAt < 0) throw new TypeError("cursor is invalid");
  return { expiresAt, id: match[2] };
}

/**
 * Read-only preview of expired scheduler leases.
 * It never changes task state and never returns lease owner/token values.
 */
export async function listExpiredAutomationLeaseRecoveryPreview(db, {
  now,
  limit = 50,
  cursor = null,
} = {}) {
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError("now is invalid");
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new RangeError("limit is invalid");
  const parsedCursor = parseCursor(cursor);

  const result = await db.prepare(
    "SELECT id,task_key,lane,status,priority,attempt_count,max_attempts,lease_expires_at,last_error_code " +
    "FROM automation_tasks WHERE status='leased' AND lease_expires_at<=? " +
    "AND (? IS NULL OR lease_expires_at>? OR (lease_expires_at=? AND id>?)) " +
    "ORDER BY lease_expires_at ASC,id ASC LIMIT ?"
  ).bind(
    now,
    parsedCursor ? parsedCursor.expiresAt : null,
    parsedCursor ? parsedCursor.expiresAt : null,
    parsedCursor ? parsedCursor.expiresAt : null,
    parsedCursor ? parsedCursor.id : null,
    limit + 1,
  ).all();

  const rows = result.results || [];
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const items = page.map((row) => {
    const attempts = Number(row.attempt_count);
    const maxAttempts = Number(row.max_attempts);
    const safeError = typeof row.last_error_code === "string" && /^[a-z0-9_:-]{1,80}$/i.test(row.last_error_code)
      ? row.last_error_code
      : null;
    return {
      taskKey: row.task_key,
      lane: row.lane,
      priority: Number(row.priority),
      attemptCount: attempts,
      maxAttempts,
      leaseExpiresAt: Number(row.lease_expires_at),
      predictedRecovery: attempts >= maxAttempts ? "failed" : "ready",
      lastErrorCode: safeError,
    };
  });

  const last = page[page.length - 1];
  return {
    now,
    limit,
    items,
    hasMore,
    nextCursor: hasMore && last ? `${Number(last.lease_expires_at)}:${last.id}` : null,
  };
}

export { MAX_LIMIT };
