const MAX_BODY_BYTES = 128 * 1024;
const PROTOCOL_VERSIONS = new Set(["2025-03-26", "2025-06-18"]);

function response(body, status = 200, headers = {}) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}
function rpcError(id, code, message, data) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message, ...(data === undefined ? {} : { data }) } };
}
function hasScope(identity, scope) {
  return (identity?.scopes || []).some((value) => value === "*" || value === scope);
}
function acceptsMediaType(header, expected) {
  return header.split(",").some((entry) => {
    const [mediaType, ...parameters] = entry.trim().toLowerCase().split(";");
    if (mediaType !== expected) return false;
    const quality = parameters.find((parameter) => parameter.trim().startsWith("q="));
    return !quality || Number(quality.trim().slice(2)) > 0;
  });
}
function validRpcId(id) {
  return id === null || typeof id === "string" || (typeof id === "number" && Number.isFinite(id));
}

function validateArguments(schema, value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "arguments must be an object";
  for (const key of schema.required || []) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) return "missing required argument: " + key;
  }
  const properties = schema.properties || {};
  if (schema.additionalProperties === false) {
    for (const key of Object.keys(value)) if (!Object.prototype.hasOwnProperty.call(properties, key)) return "unknown argument: " + key;
  }
  for (const [key, spec] of Object.entries(properties)) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    const actual = value[key];
    if (spec.type === "string" && (typeof actual !== "string" || (spec.minLength && actual.length < spec.minLength) || (spec.maxLength && actual.length > spec.maxLength))) return "invalid string argument: " + key;
    if (spec.type === "object" && (!actual || typeof actual !== "object" || Array.isArray(actual))) return "invalid object argument: " + key;
    if (spec.type === "integer" && (!Number.isSafeInteger(actual) || (spec.minimum !== undefined && actual < spec.minimum) || (spec.maximum !== undefined && actual > spec.maximum))) return "invalid integer argument: " + key;
  }
  return null;
}

const TOOL_DEFINITIONS = [
  {
    name: "agents.get",
    description: "Get one Agent registered in the authenticated tenant by its tenant-scoped Agent ID.",
    inputSchema: { type: "object", properties: { agentId: { type: "string", minLength: 1, maxLength: 128 } }, required: ["agentId"], additionalProperties: false },
    scope: "agents:read", service: "getAgent",
  },
  {
    name: "agents.discover",
    description: "Find active Agents registered in the authenticated tenant by capability.",
    inputSchema: { type: "object", properties: { capability: { type: "string", minLength: 1, maxLength: 80 } }, required: ["capability"], additionalProperties: false },
    scope: "agents:read", service: "discoverAgents",
  },
  {
    name: "messages.send",
    description: "Submit a tenant-scoped message using an idempotency key.",
    inputSchema: { type: "object", properties: {
      conversationId: { type: "string", minLength: 1, maxLength: 128 },
      senderAgentId: { type: "string", minLength: 1, maxLength: 128 },
      recipientAgentId: { type: "string", maxLength: 128 },
      idempotencyKey: { type: "string", minLength: 1, maxLength: 128 },
      payload: { type: "object" },
    }, required: ["conversationId", "senderAgentId", "idempotencyKey", "payload"], additionalProperties: false },
    scope: "messages:send", service: "sendMessage",
  },
  {
    name: "tasks.submit",
    description: "Submit a tenant-scoped A2A task.",
    inputSchema: { type: "object", properties: {
      contextId: { type: "string", minLength: 1, maxLength: 128 },
      initiatorAgentId: { type: "string", minLength: 1, maxLength: 128 },
      targetAgentId: { type: "string", maxLength: 128 },
      idempotencyKey: { type: "string", minLength: 1, maxLength: 128 },
      task: { type: "object" },
    }, required: ["contextId", "initiatorAgentId", "idempotencyKey", "task"], additionalProperties: false },
    scope: "tasks:write", service: "submitTask",
  },
  {
    name: "usage.events.list",
    description: "List usage events for the authenticated tenant within a bounded time window.",
    inputSchema: { type: "object", properties: {
      since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 },
      limit: { type: "integer", minimum: 1, maximum: 100 }, after: { type: "string", maxLength: 128 },
      eventType: { type: "string", maxLength: 64 },
    }, additionalProperties: false },
    scope: "usage:read", service: "listUsageEvents",
  },
  {
    name: "usage.daily.series",
    description: "Read daily usage event and unit aggregates for the authenticated tenant.",
    inputSchema: { type: "object", properties: {
      since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 }, eventType: { type: "string", maxLength: 64 },
    }, additionalProperties: false },
    scope: "usage:read", service: "getUsageDailySeries",
  },
  {
    name: "billing.subscription.events.list",
    description: "List subscription lifecycle events for the authenticated tenant within a bounded 366-day window.",
    inputSchema: { type: "object", properties: {
      since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 },
      limit: { type: "integer", minimum: 1, maximum: 100 }, after: { type: "string", maxLength: 128 },
      subscriptionId: { type: "string", maxLength: 128 },
    }, additionalProperties: false },
    scope: "billing:read", service: "listSubscriptionEvents",
  },
  {
    name: "billing.subscriptions.cancel",
    description: "Schedule cancellation at the end of the current billing period. Requires billing:write and an idempotency key.",
    inputSchema: { type: "object", properties: {
      subscriptionId: { type: "string", minLength: 1, maxLength: 128 },
      idempotencyKey: { type: "string", minLength: 1, maxLength: 128 },
    }, required: ["subscriptionId", "idempotencyKey"], additionalProperties: false },
    scope: "billing:write", service: "scheduleSubscriptionCancellation",
  },
  {
    name: "billing.provider.events.get",
    description: "Get safe metadata for one billing provider webhook event in the authenticated tenant; payloads, digests and secrets are never returned.",
    inputSchema: { type: "object", properties: {
      eventId: { type: "string", minLength: 1, maxLength: 128 },
    }, required: ["eventId"], additionalProperties: false },
    scope: "billing:read", service: "getBillingProviderEvent",
  },
  {
    name: "billing.provider.events.list",
    description: "List safe metadata for billing provider webhook events in the authenticated tenant; payloads and secrets are never returned.",
    inputSchema: { type: "object", properties: {
      limit: { type: "integer", minimum: 1, maximum: 100 },
      after: { type: "string", maxLength: 128 },
      status: { type: "string", maxLength: 16 },
      type: { type: "string", maxLength: 128 },
    }, additionalProperties: false },
    scope: "billing:read", service: "listBillingProviderEvents",
  },
  {
    name: "audit.events.get",
    description: "Get one safe audit event in the authenticated tenant; sensitive metadata fields are removed.",
    inputSchema: { type: "object", properties: {
      eventId: { type: "string", minLength: 1, maxLength: 128 },
    }, required: ["eventId"], additionalProperties: false },
    scope: "audit:read", service: "getAuditEvent",
  },
  {
    name: "audit.events.list",
    description: "List safe audit events for the authenticated tenant with bounded time and filter-bound cursor pagination.",
    inputSchema: { type: "object", properties: {
      since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 },
      limit: { type: "integer", minimum: 1, maximum: 100 }, after: { type: "string", maxLength: 128 },
      action: { type: "string", maxLength: 96 }, resourceType: { type: "string", maxLength: 64 },
      outcome: { type: "string", maxLength: 16 }, actorKeyId: { type: "string", maxLength: 128 },
    }, additionalProperties: false },
    scope: "audit:read", service: "listAuditEvents",
  },
  {
    name: "usage.summary",
    description: "Read the authenticated tenant's current usage and plan allowance.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    scope: "usage:read", service: "getUsageSummary",
  },
];

export function createMcpHandler({ services = {}, serverInfo = { name: "a2a-hub", version: "0.1.0" } } = {}) {
  return async function handleMcpRequest(request, identity) {
    if (!identity?.tenantId) return response({ error: "unauthorized" }, 401);
    if (request.method === "GET") {
      // This stateless server does not emit server-initiated messages or keep SSE streams.
      return response({ error: "method_not_allowed" }, 405, { allow: "POST" });
    }
    if (request.method !== "POST") return response({ error: "method_not_allowed" }, 405, { allow: "POST" });
    const contentType = request.headers.get("content-type") || "";
    if (!contentType.toLowerCase().startsWith("application/json")) return response({ error: "unsupported_media_type" }, 415);
    const accept = request.headers.get("accept") || "";
    if (!acceptsMediaType(accept, "application/json") || !acceptsMediaType(accept, "text/event-stream")) {
      return response({ error: "accept_must_include_json_and_event_stream" }, 406);
    }
    try {
      const declaredLength = request.headers.get("content-length");
      if (declaredLength && /^\d+$/.test(declaredLength) && Number(declaredLength) > MAX_BODY_BYTES) return response({ error: "request_too_large" }, 413);
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) return response({ error: "request_too_large" }, 413);
      const rpc = JSON.parse(raw);
      if (!rpc || typeof rpc !== "object" || Array.isArray(rpc) || rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string" || (rpc.id !== undefined && !validRpcId(rpc.id))) {
        return response(rpcError(rpc?.id, -32600, "Invalid Request"), 400);
      }
      if (rpc.method === "initialize") {
        if (rpc.id === undefined) return response(rpcError(null, -32600, "initialize must be a request"), 400);
        const requested = rpc.params?.protocolVersion;
        const protocolVersion = PROTOCOL_VERSIONS.has(requested) ? requested : "2025-06-18";
        return response({ jsonrpc: "2.0", id: rpc.id, result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo,
          instructions: "Stateless Streamable HTTP mode. All tool operations are scoped to the authenticated tenant.",
        } }, 200, { "MCP-Protocol-Version": protocolVersion });
      }

      const protocolVersion = request.headers.get("MCP-Protocol-Version");
      if (!protocolVersion || !PROTOCOL_VERSIONS.has(protocolVersion)) {
        return response({ error: "unsupported_or_missing_mcp_protocol_version" }, 400);
      }
      const respond = (body, status = 200, headers = {}) =>
        response(body, status, { "MCP-Protocol-Version": protocolVersion, ...headers });
      const notification = rpc.id === undefined;
      const params = rpc.params ?? {};
      if (!params || typeof params !== "object" || Array.isArray(params)) return respond(rpcError(rpc.id, -32602, "Invalid params"), 400);
      if (rpc.method === "notifications/initialized" || rpc.method === "notifications/cancelled") {
        return notification ? respond(null, 202) : respond(rpcError(rpc.id, -32600, "Notifications must not include an id"), 400);
      }
      if (notification) return respond(null, 202);
      if (rpc.method === "ping") return respond({ jsonrpc: "2.0", id: rpc.id, result: {} });
      if (rpc.method === "tools/list") {
        return respond({ jsonrpc: "2.0", id: rpc.id, result: { tools: TOOL_DEFINITIONS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) } });
      }
      if (rpc.method === "tools/call") {
        const name = params.name;
        const tool = TOOL_DEFINITIONS.find((item) => item.name === name);
        if (!tool) return respond(rpcError(rpc.id, -32602, "Unknown tool", { tool: name }));
        if (!hasScope(identity, tool.scope)) return respond({ jsonrpc: "2.0", id: rpc.id, result: { isError: true, content: [{ type: "text", text: "insufficient_scope" }] } });
        const args = params.arguments ?? {};
        const argumentError = validateArguments(tool.inputSchema, args);
        if (argumentError) return respond(rpcError(rpc.id, -32602, "Invalid tool arguments", { detail: argumentError }));
        const service = services[tool.service];
        if (typeof service !== "function") return respond({ jsonrpc: "2.0", id: rpc.id, result: { isError: true, content: [{ type: "text", text: "tool_unavailable" }] } });
        try {
          const result = await service({ tenantId: identity.tenantId, scopes: identity.scopes || [] }, args);
          return respond({ jsonrpc: "2.0", id: rpc.id, result: { isError: false, content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result } });
        } catch (error) {
          return respond({ jsonrpc: "2.0", id: rpc.id, result: { isError: true, content: [{ type: "text", text: error?.message || "tool_execution_failed" }] } });
        }
      }
      return respond(rpcError(rpc.id, -32601, "Method not found"), 200);
    } catch (error) {
      if (error instanceof SyntaxError) return response(rpcError(null, -32700, "Parse error"), 400);
      return response({ error: "mcp_server_error" }, 500);
    }
  };
}
export { TOOL_DEFINITIONS };
