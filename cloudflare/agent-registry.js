const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function isNonPublicHostname(hostname) {
  const host = hostname.toLowerCase();
  if (!host || host.includes(":") || /^\d+(?:\.\d+){3}$/.test(host)) return true;
  return host === "localhost" || host.endsWith(".localhost") ||
    host.endsWith(".local") || host.endsWith(".internal") ||
    host.endsWith(".test") || !host.includes(".");
}

function validateAgent(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("agent body must be an object");
  if (typeof input.externalId !== "string" || !ID_RE.test(input.externalId)) throw new TypeError("externalId is invalid");
  if (typeof input.name !== "string" || !input.name.trim() || input.name.length > 120) throw new TypeError("name must be 1-120 characters");
  if (typeof input.protocol !== "string" || !/^[a-z][a-z0-9+.-]{1,31}$/i.test(input.protocol)) throw new TypeError("protocol is invalid");
  if (input.endpoint !== undefined && input.endpoint !== null) {
    let endpoint;
    try { endpoint = new URL(input.endpoint); } catch { throw new TypeError("endpoint must be an absolute HTTPS URL"); }
    if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || isNonPublicHostname(endpoint.hostname)) {
      throw new TypeError("endpoint must use public HTTPS without credentials");
    }
  }
  const capabilities = input.capabilities ?? {};
  if (!capabilities || typeof capabilities !== "object" || Array.isArray(capabilities)) throw new TypeError("capabilities must be an object");
  const encoded = JSON.stringify(capabilities);
  if (encoded.length > 16384) throw new RangeError("capabilities exceed 16 KiB");
  return {
    externalId: input.externalId,
    name: input.name.trim(),
    protocol: input.protocol,
    endpoint: input.endpoint || null,
    capabilitiesJson: encoded,
  };
}

export async function registerAgent(db, tenantId, input, now = Math.floor(Date.now() / 1000)) {
  if (typeof tenantId !== "string" || !tenantId.trim()) throw new TypeError("tenantId is required");
  const agent = validateAgent(input);
  const id = crypto.randomUUID();
  const row = await db.prepare(
    "INSERT INTO agents(id, tenant_id, external_id, display_name, protocol, endpoint, status, capabilities_json, created_at, updated_at) VALUES(?,?,?,?,?,?, 'pending', ?, ?, ?) ON CONFLICT(tenant_id, external_id) DO UPDATE SET display_name=excluded.display_name, protocol=excluded.protocol, endpoint=excluded.endpoint, capabilities_json=excluded.capabilities_json, status=CASE WHEN agents.status='disabled' THEN 'disabled' ELSE 'pending' END, updated_at=excluded.updated_at RETURNING id, tenant_id, external_id, display_name, protocol, endpoint, status, capabilities_json, created_at, updated_at"
  ).bind(id, tenantId, agent.externalId, agent.name, agent.protocol, agent.endpoint, agent.capabilitiesJson, now, now).first();
  if (!row) throw new Error("tenant does not exist or is not eligible for agent registration");
  return presentAgent(row);
}

function presentAgent(row) {
  let capabilities = {};
  try { capabilities = JSON.parse(row.capabilities_json || "{}"); } catch { capabilities = {}; }
  return {
    id: row.id,
    tenantId: row.tenant_id,
    externalId: row.external_id,
    name: row.display_name,
    protocol: row.protocol,
    endpoint: row.endpoint,
    status: row.status,
    capabilities,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function getAgent(db, tenantId, agentId) {
  const row = await db.prepare(
    "SELECT id, tenant_id, external_id, display_name, protocol, endpoint, status, capabilities_json, created_at, updated_at FROM agents WHERE tenant_id=? AND id=? LIMIT 1"
  ).bind(tenantId, agentId).first();
  return row ? presentAgent(row) : null;
}

export async function listAgents(db, tenantId, { limit = 50, after = "", status = "" } = {}) {
  if (typeof tenantId !== "string" || !ID_RE.test(tenantId)) throw new TypeError("tenantId is invalid");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError("limit must be between 1 and 100");
  if (status && !["pending", "active", "unavailable", "disabled"].includes(status)) throw new TypeError("status is invalid");
  if (after && !ID_RE.test(after)) throw new TypeError("cursor is invalid");
  const rows = await db.prepare(
    "SELECT id, tenant_id, external_id, display_name, protocol, endpoint, status, capabilities_json, created_at, updated_at FROM agents WHERE tenant_id=? AND (?='' OR status=?) AND id>? ORDER BY id LIMIT ?"
  ).bind(tenantId, status, status, after, limit + 1).all();
  const items = (rows.results || []).slice(0, limit).map(presentAgent);
  return { items, nextCursor: (rows.results || []).length > limit ? items.at(-1).id : null };
}

export async function discoverAgents(db, tenantId, capability, options = {}) {
  if (typeof capability !== "string" || !/^[a-zA-Z0-9._:-]{1,80}$/.test(capability)) throw new TypeError("capability is invalid");
  const limit = options.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError("limit must be between 1 and 100");
  const after = options.after || "";
  const rows = await db.prepare(
    "SELECT id, tenant_id, external_id, display_name, protocol, endpoint, status, capabilities_json, created_at, updated_at FROM agents WHERE tenant_id=? AND status='active' AND (EXISTS (SELECT 1 FROM json_each(agents.capabilities_json) WHERE key=? AND value=1) OR EXISTS (SELECT 1 FROM json_each(COALESCE(json_extract(agents.capabilities_json,'$.skills'),'[]')) WHERE value=?)) AND id>? ORDER BY id LIMIT ?"
  ).bind(tenantId, capability, capability, after, limit + 1).all();
  const found = rows.results || [];
  const items = found.slice(0, limit).map(presentAgent);
  return { items, nextCursor: found.length > limit ? items.at(-1).id : null };
}

export async function heartbeatAgent(db, tenantId, agentId, now = Math.floor(Date.now() / 1000)) {
  const result = await db.prepare(
    "UPDATE agents SET status='active', updated_at=? WHERE tenant_id=? AND id=? AND status IN ('pending','active','unavailable')"
  ).bind(now, tenantId, agentId).run();
  return Number(result.meta?.changes || 0) === 1;
}

export async function disableAgent(db, tenantId, agentId, now = Math.floor(Date.now() / 1000)) {
  const result = await db.prepare(
    "UPDATE agents SET status='disabled', updated_at=? WHERE tenant_id=? AND id=? AND status!='disabled'"
  ).bind(now, tenantId, agentId).run();
  return Number(result.meta?.changes || 0) === 1;
}

export async function getAgentHealthSummary(db, tenantId, { staleAfter = 300 } = {}, now = Math.floor(Date.now() / 1000)) {
  if (typeof tenantId !== "string" || !tenantId.trim()) throw new TypeError("tenantId is required");
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("timestamp is invalid");
  if (!Number.isInteger(staleAfter) || staleAfter < 60 || staleAfter > 604800) {
    throw new RangeError("staleAfter must be between 60 and 604800 seconds");
  }
  const staleBefore = Math.max(0, now - staleAfter);
  const row = await db.prepare(
    "SELECT COUNT(*) AS total_count,COALESCE(SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END),0) AS pending_count,COALESCE(SUM(CASE WHEN status='active' THEN 1 ELSE 0 END),0) AS active_count,COALESCE(SUM(CASE WHEN status='unavailable' THEN 1 ELSE 0 END),0) AS unavailable_count,COALESCE(SUM(CASE WHEN status='disabled' THEN 1 ELSE 0 END),0) AS disabled_count,COALESCE(SUM(CASE WHEN status='active' AND updated_at<? THEN 1 ELSE 0 END),0) AS stale_active_count FROM agents WHERE tenant_id=?"
  ).bind(staleBefore, tenantId).first();
  return {
    total: Number(row?.total_count || 0),
    pending: Number(row?.pending_count || 0),
    active: Number(row?.active_count || 0),
    unavailable: Number(row?.unavailable_count || 0),
    disabled: Number(row?.disabled_count || 0),
    staleActive: Number(row?.stale_active_count || 0),
    staleAfter,
  };
}

export async function handleAgentRequest(request, db, identity) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, "");
  const tenantId = identity?.tenantId;
  const scopes = identity?.scopes || [];
  if (!tenantId) return json({ error: "unauthorized" }, 401);
  const has = (scope) => scopes.includes("*") || scopes.includes(scope);
  try {
    if (path === "/v1/agents/health" && request.method === "GET") {
      if (!has("agents:read")) return json({ error: "insufficient_scope" }, 403);
      const keys = [...url.searchParams.keys()];
      if (keys.some((key) => key !== "staleAfter") || url.searchParams.getAll("staleAfter").length > 1 ||
          [...url.searchParams.entries()].some(([, value]) => value === "")) {
        return json({ error: "invalid_agent_parameter" }, 400);
      }
      const raw = url.searchParams.get("staleAfter");
      if (raw !== null && !/^\d+$/.test(raw)) return json({ error: "invalid_stale_after" }, 400);
      const staleAfter = raw === null ? 300 : Number(raw);
      if (!Number.isSafeInteger(staleAfter)) return json({ error: "invalid_stale_after" }, 400);
      return json(await getAgentHealthSummary(db, tenantId, { staleAfter }));
    }
    if (path === "/v1/agents/discover" && request.method === "GET") {
      if (!has("agents:read")) return json({ error: "insufficient_scope" }, 403);
      const capability = url.searchParams.get("capability") || "";
      const result = await discoverAgents(db, tenantId, capability);
      return json(result);
    }
    if (path === "/v1/agents" && request.method === "GET") {
      if (!has("agents:read")) return json({ error: "insufficient_scope" }, 403);
      const allowed = new Set(["limit", "after", "status"]);
      const keys = [...url.searchParams.keys()];
      if (keys.some((key) => !allowed.has(key)) || [...allowed].some((key) => url.searchParams.getAll(key).length > 1) ||
          [...url.searchParams.entries()].some(([, value]) => value === "")) return json({ error: "invalid_agent_parameter" }, 400);
      const limitRaw = url.searchParams.get("limit") || "50";
      if (!/^\d+$/.test(limitRaw)) return json({ error: "invalid_limit" }, 400);
      const result = await listAgents(db, tenantId, {
        limit: Number(limitRaw), after: url.searchParams.get("after") || "", status: url.searchParams.get("status") || "",
      });
      return json(result);
    }
    if (path === "/v1/agents" && request.method === "POST") {
      if (!has("agents:write")) return json({ error: "insufficient_scope" }, 403);
      const body = await request.json();
      return json({ agent: await registerAgent(db, tenantId, body) }, 201);
    }
    const match = /^\/v1\/agents\/([^/]+)(?:\/(heartbeat))?$/.exec(path);
    if (match && match[2] === "heartbeat" && request.method === "POST") {
      if (!has("agents:write")) return json({ error: "insufficient_scope" }, 403);
      const ok = await heartbeatAgent(db, tenantId, decodeURIComponent(match[1]));
      return ok ? json({ status: "active" }) : json({ error: "agent_not_found" }, 404);
    }
    if (match && !match[2] && request.method === "GET") {
      if (!has("agents:read")) return json({ error: "insufficient_scope" }, 403);
      const agent = await getAgent(db, tenantId, decodeURIComponent(match[1]));
      return agent ? json({ agent }) : json({ error: "agent_not_found" }, 404);
    }
    if (match && !match[2] && request.method === "DELETE") {
      if (!has("agents:write")) return json({ error: "insufficient_scope" }, 403);
      const ok = await disableAgent(db, tenantId, decodeURIComponent(match[1]));
      return ok ? json({ status: "disabled" }) : json({ error: "agent_not_found" }, 404);
    }
    return json({ error: "not_found" }, 404);
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError || error instanceof RangeError) {
      return json({ error: "invalid_request", detail: error.message }, 400);
    }
    return json({ error: "agent_registry_unavailable" }, 503);
  }
}
