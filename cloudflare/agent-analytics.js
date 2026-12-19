const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_RANGE_SECONDS = 366 * 86400;

function validateTenant(tenantId) {
  if (typeof tenantId !== "string" || !ID.test(tenantId)) throw new TypeError("tenantId is invalid");
}
function validateWindow(tenantId, { since, until } = {}) {
  validateTenant(tenantId);
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(until) || until <= since) {
    throw new RangeError("Agent analytics time range is invalid");
  }
  if (until - since > MAX_RANGE_SECONDS) throw new RangeError("Agent analytics range exceeds 366 days");
}

export async function getAgentInventorySummary(db, tenantId) {
  validateTenant(tenantId);
  const result = await db.prepare(
    "SELECT status,protocol,COUNT(*) AS agent_count,MIN(created_at) AS first_created_at,MAX(created_at) AS last_created_at FROM agents WHERE tenant_id=? GROUP BY status,protocol ORDER BY status ASC,protocol ASC"
  ).bind(tenantId).all();
  const groups = (result.results || []).map((row) => ({
    status: row.status,
    protocol: row.protocol,
    agentCount: Number(row.agent_count || 0),
    firstCreatedAt: row.first_created_at ?? null,
    lastCreatedAt: row.last_created_at ?? null,
  }));
  return { totalAgents: groups.reduce((sum, group) => sum + group.agentCount, 0), groups };
}

export async function getAgentActivityDaily(db, tenantId, { since, until } = {}) {
  validateWindow(tenantId, { since, until });
  const result = await db.prepare(
    "SELECT strftime('%Y-%m-%d',u.occurred_at,'unixepoch') AS day,COUNT(DISTINCT u.agent_id) AS active_agent_count,COUNT(*) AS event_count,COALESCE(SUM(u.units),0) AS units FROM usage_events u INNER JOIN agents a ON a.id=u.agent_id AND a.tenant_id=u.tenant_id WHERE u.tenant_id=? AND u.agent_id IS NOT NULL AND u.occurred_at>=? AND u.occurred_at<? GROUP BY day ORDER BY day ASC"
  ).bind(tenantId, since, until).all();
  return {
    period: { since, until },
    days: (result.results || []).map((row) => ({
      day: row.day,
      activeAgentCount: Number(row.active_agent_count || 0),
      eventCount: Number(row.event_count || 0),
      units: Number(row.units || 0),
    })),
  };
}

export async function getAgentIdleSummary(db, tenantId, { since, until } = {}) {
  validateWindow(tenantId, { since, until });
  const result = await db.prepare(
    "SELECT a.status,a.protocol,COUNT(*) AS idle_agent_count FROM agents a LEFT JOIN usage_events u ON u.tenant_id=a.tenant_id AND u.agent_id=a.id AND u.occurred_at>=? AND u.occurred_at<? WHERE a.tenant_id=? AND u.id IS NULL GROUP BY a.status,a.protocol ORDER BY a.status ASC,a.protocol ASC"
  ).bind(since, until, tenantId).all();
  const groups = (result.results || []).map((row) => ({
    status: row.status,
    protocol: row.protocol,
    idleAgentCount: Number(row.idle_agent_count || 0),
  }));
  return { period: { since, until }, totalIdleAgents: groups.reduce((sum, group) => sum + group.idleAgentCount, 0), groups };
}
