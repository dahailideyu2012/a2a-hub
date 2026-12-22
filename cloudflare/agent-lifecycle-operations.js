const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DAY = 86400;

function validateTenant(tenantId) {
  if (typeof tenantId !== "string" || !ID.test(tenantId)) throw new TypeError("tenantId is invalid");
}
function validateWindow(now, staleAfterSeconds, limit) {
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError("now is invalid");
  if (!Number.isSafeInteger(staleAfterSeconds) || staleAfterSeconds < 60 || staleAfterSeconds > 30 * DAY) {
    throw new RangeError("staleAfterSeconds must be between 60 seconds and 30 days");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new RangeError("limit must be between 1 and 500");
  return Math.max(0, now - staleAfterSeconds);
}

/**
 * Move only stale active agents to unavailable. The updated_at predicate is
 * repeated in the UPDATE so a concurrent heartbeat wins instead of being
 * overwritten by a stale sweep.
 */
export async function markStaleAgentsUnavailable(db, tenantId, {
  now = Math.floor(Date.now() / 1000), staleAfterSeconds = 300, limit = 100,
} = {}) {
  validateTenant(tenantId);
  const cutoff = validateWindow(now, staleAfterSeconds, limit);
  const result = await db.prepare(
    "UPDATE agents SET status='unavailable',updated_at=? WHERE tenant_id=? AND status='active' AND updated_at<=? AND id IN (SELECT id FROM agents WHERE tenant_id=? AND status='active' AND updated_at<=? ORDER BY updated_at,id LIMIT ?) RETURNING id,external_id,updated_at"
  ).bind(now, tenantId, cutoff, tenantId, cutoff, limit).all();
  const agents = result.results || [];
  return { checkedAt: now, cutoff, changed: agents.length, agents: agents.map(row => ({
    id: row.id, externalId: row.external_id, status: "unavailable", updatedAt: row.updated_at,
  })) };
}
