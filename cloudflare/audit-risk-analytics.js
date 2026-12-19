const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DAY = 86400;
function validateRange(tenantId, { since, until } = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId)) throw new TypeError("tenantId is invalid");
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(until) || until <= since) throw new RangeError("audit risk range is invalid");
  if (until - since > 366 * DAY) throw new RangeError("audit risk range exceeds 366 days");
}

export async function getAuditActionRiskDaily(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const result = await db.prepare("SELECT strftime('%Y-%m-%d',occurred_at,'unixepoch') AS day,action,COUNT(*) AS risk_event_count,SUM(CASE WHEN outcome='denied' THEN 1 ELSE 0 END) AS denied_count,SUM(CASE WHEN outcome='failure' THEN 1 ELSE 0 END) AS failure_count,COUNT(DISTINCT actor_key_id) AS actor_count FROM audit_events WHERE tenant_id=? AND outcome IN ('denied','failure') AND occurred_at>=? AND occurred_at<? GROUP BY day,action ORDER BY day ASC,action ASC")
    .bind(tenantId, since, until).all();
  return { period: { since, until }, days: (result.results || []).map(row => ({
    day: row.day, action: row.action, riskEventCount: Number(row.risk_event_count || 0),
    deniedCount: Number(row.denied_count || 0), failureCount: Number(row.failure_count || 0),
    actorCount: Number(row.actor_count || 0),
  })) };
}

export async function getAuditActionRiskSummary(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const result = await db.prepare("SELECT action,COUNT(*) AS risk_event_count,SUM(CASE WHEN outcome='denied' THEN 1 ELSE 0 END) AS denied_count,SUM(CASE WHEN outcome='failure' THEN 1 ELSE 0 END) AS failure_count,COUNT(DISTINCT actor_key_id) AS actor_count,MIN(occurred_at) AS first_occurred_at,MAX(occurred_at) AS last_occurred_at FROM audit_events WHERE tenant_id=? AND outcome IN ('denied','failure') AND occurred_at>=? AND occurred_at<? GROUP BY action ORDER BY risk_event_count DESC,action ASC")
    .bind(tenantId, since, until).all();
  return { period: { since, until }, actions: (result.results || []).map(row => ({
    action: row.action, riskEventCount: Number(row.risk_event_count || 0),
    deniedCount: Number(row.denied_count || 0), failureCount: Number(row.failure_count || 0),
    actorCount: Number(row.actor_count || 0), firstOccurredAt: row.first_occurred_at,
    lastOccurredAt: row.last_occurred_at,
  })) };
}

export async function getAuditResourceRiskSummary(db, tenantId, { since, until } = {}) {
  validateRange(tenantId, { since, until });
  const result = await db.prepare("SELECT resource_type,COUNT(*) AS risk_event_count,SUM(CASE WHEN outcome='denied' THEN 1 ELSE 0 END) AS denied_count,SUM(CASE WHEN outcome='failure' THEN 1 ELSE 0 END) AS failure_count,COUNT(DISTINCT action) AS action_count,MIN(occurred_at) AS first_occurred_at,MAX(occurred_at) AS last_occurred_at FROM audit_events WHERE tenant_id=? AND outcome IN ('denied','failure') AND occurred_at>=? AND occurred_at<? GROUP BY resource_type ORDER BY risk_event_count DESC,resource_type ASC")
    .bind(tenantId, since, until).all();
  return { period: { since, until }, resources: (result.results || []).map(row => ({
    resourceType: row.resource_type, riskEventCount: Number(row.risk_event_count || 0),
    deniedCount: Number(row.denied_count || 0), failureCount: Number(row.failure_count || 0),
    actionCount: Number(row.action_count || 0), firstOccurredAt: row.first_occurred_at,
    lastOccurredAt: row.last_occurred_at,
  })) };
}
