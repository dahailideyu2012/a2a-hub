const EVENT_TYPES = new Set(["message.accepted", "message.delivered", "task.submitted", "task.completed", "agent.execution"]);
const MAX_RANGE_SECONDS = 366 * 86400;
const MAX_DAILY_ROWS = 367;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

function validId(value, name) {
  if (typeof value !== "string" || !value.trim() || value.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) {
    throw new TypeError(name + " is invalid");
  }
  return value;
}

function monthStart(timestamp) {
  const date = new Date(timestamp * 1000);
  return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 1000);
}

function csvField(value) {
  let text = String(value ?? "");
  if (/^[\\s]*[=+\\-@]/.test(text) || /^[\\t\\r\\n]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function csvResponse(rows) {
  const lines = ["date,event_count,units"];
  for (const row of rows) {
    lines.push([row.day, Number(row.event_count || 0), Number(row.units || 0)].map(csvField).join(","));
  }
  return new Response(lines.join("\\r\\n") + "\\r\\n", {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="usage-daily.csv"',
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

function parseOptions(url, now) {
  const allowed = new Set(["since", "until", "eventType"]);
  const entries = [...url.searchParams.entries()];
  if (entries.some(([key, value]) => !allowed.has(key) || value === "") ||
      [...allowed].some((key) => url.searchParams.getAll(key).length > 1)) {
    throw new TypeError("usage query parameters are invalid");
  }
  const parseInteger = (name) => {
    const raw = url.searchParams.get(name);
    if (raw === null) return undefined;
    if (!/^\\d+$/.test(raw)) throw new TypeError(name + " must be an integer");
    const value = Number(raw);
    if (!Number.isSafeInteger(value)) throw new TypeError(name + " must be a safe integer");
    return value;
  };
  const since = parseInteger("since") ?? monthStart(now);
  const until = parseInteger("until") ?? now + 1;
  const eventType = url.searchParams.get("eventType") ?? "";
  if (since < 0 || until <= since || until - since > MAX_RANGE_SECONDS) throw new RangeError("usage range must be positive and no longer than 366 days");
  if (eventType && !EVENT_TYPES.has(eventType)) throw new TypeError("eventType is unsupported");
  return { since, until, eventType };
}

async function entityExists(db, tenantId, kind, id) {
  const table = kind === "agent" ? "agents" : "api_keys";
  return db.prepare("SELECT id FROM " + table + " WHERE tenant_id=? AND id=? LIMIT 1").bind(tenantId, id).first();
}

async function queryDailyRows(db, tenantId, kind, id, options) {
  const { since, until, eventType } = options;
  let sql;
  let args;
  if (kind === "agent") {
    sql = "SELECT strftime('%Y-%m-%d', u.occurred_at, 'unixepoch') AS day, COUNT(*) AS event_count, COALESCE(SUM(u.units),0) AS units FROM usage_events u INNER JOIN agents a ON a.id=u.agent_id AND a.tenant_id=u.tenant_id WHERE u.tenant_id=? AND a.id=? AND u.occurred_at>=? AND u.occurred_at<? AND (?='' OR u.event_type=?) GROUP BY day ORDER BY day ASC LIMIT ?";
    args = [tenantId, id, since, until, eventType, eventType, MAX_DAILY_ROWS];
  } else if (kind === "api_key") {
    sql = "SELECT strftime('%Y-%m-%d', u.occurred_at, 'unixepoch') AS day, COUNT(*) AS event_count, COALESCE(SUM(u.units),0) AS units FROM usage_events u INNER JOIN api_keys k ON k.id=u.api_key_id AND k.tenant_id=u.tenant_id WHERE u.tenant_id=? AND k.id=? AND u.occurred_at>=? AND u.occurred_at<? AND (?='' OR u.event_type=?) GROUP BY day ORDER BY day ASC LIMIT ?";
    args = [tenantId, id, since, until, eventType, eventType, MAX_DAILY_ROWS];
  } else {
    sql = "SELECT strftime('%Y-%m-%d', occurred_at, 'unixepoch') AS day, COUNT(*) AS event_count, COALESCE(SUM(units),0) AS units FROM usage_events WHERE tenant_id=? AND occurred_at>=? AND occurred_at<? AND (?='' OR event_type=?) GROUP BY day ORDER BY day ASC LIMIT ?";
    args = [tenantId, since, until, eventType, eventType, MAX_DAILY_ROWS];
  }
  const result = await db.prepare(sql).bind(...args).all();
  return result.results || [];
}

export async function handleUsageDailyCsvExport(request, db, identity, kind = "tenant", rawId = null, now = Math.floor(Date.now() / 1000)) {
  if (!identity?.tenantId) return json({ error: "unauthorized" }, 401);
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  const scopes = identity.scopes || [];
  const required = kind === "agent" ? ["agents:read", "usage:read"] : kind === "api_key" ? ["keys:read", "usage:read"] : ["usage:read"];
  if (!scopes.includes("*") && !required.every((scope) => scopes.includes(scope))) return json({ error: "insufficient_scope" }, 403);
  if (!["tenant", "agent", "api_key"].includes(kind)) return json({ error: "not_found" }, 404);

  let id = null;
  try {
    if (kind !== "tenant") id = validId(decodeURIComponent(rawId ?? ""), kind === "agent" ? "agentId" : "apiKeyId");
    const options = parseOptions(new URL(request.url), now);
    if (id && !(await entityExists(db, identity.tenantId, kind, id))) {
      return json({ error: kind === "agent" ? "agent_not_found" : "api_key_not_found" }, 404);
    }
    const rows = await queryDailyRows(db, identity.tenantId, kind, id, options);
    return csvResponse(rows);
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError || error instanceof URIError) {
      return json({ error: "invalid_request", detail: error.message }, 400);
    }
    return json({ error: "usage_export_unavailable" }, 503);
  }
}
