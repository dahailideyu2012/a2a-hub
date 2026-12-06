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
  }
  return null;
}

const TOOL_DEFINITIONS = [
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
    name: "usage.summary",
    description: "Read the authenticated tenant's current usage and plan allowance.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    scope: "usage:read", service: "getUsageSummary",
  },
];

export function createMcpHandler({ services = {}, serverInfo = { name: "a2a-hub", version: "0.1.0" } } = {}) {
  return async function handleMcpRequest(request, identity) {
    if (request.method !== "POST") return response({ error: "method_not_allowed" }, 405, { allow: "POST" });
    if (!identity?.tenantId) return response({ error: "unauthorized" }, 401);
    const contentType = request.headers.get("content-type") || "";
    if (!contentType.toLowerCase().startsWith("application/json")) return response({ error: "unsupported_media_type" }, 415);
    try {
      const declaredLength = request.headers.get("content-length");
      if (declaredLength && /^\\d+$/.test(declaredLength) && Number(declaredLength) > MAX_BODY_BYTES) return response({ error: "request_too_large" }, 413);
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) return response({ error: "request_too_large" }, 413);
      const rpc = JSON.parse(raw);
      if (!rpc || typeof rpc !== "object" || Array.isArray(rpc) || rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string" || (rpc.id !== undefined && !validRpcId(rpc.id))) {
        return response(rpcError(rpc?.id, -32600, "Invalid Request"), 400);
      }
      const notification = rpc.id === undefined;
      const params = rpc.params ?? {};
      if (!params || typeof params !== "object" || Array.isArray(params)) return response(rpcError(rpc.id, -32602, "Invalid params"), 400);
      if (rpc.method === "notifications/initialized" || rpc.method === "notifications/cancelled") {
        return notification ? response(null, 202) : response(rpcError(rpc.id, -32600, "Notifications must not include an id"), 400);
      }
      if (notification) return response(null, 202);
      if (rpc.method === "initialize") {
        const requested = params.protocolVersion;
        const protocolVersion = PROTOCOL_VERSIONS.has(requested) ? requested : "2025-06-18";
        return response({ jsonrpc: "2.0", id: rpc.id, result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo,
          instructions: "All tool operations are scoped to the authenticated tenant. Credentials are supplied by the hosting Worker.",
        } });
      }
      if (rpc.method === "ping") return response({ jsonrpc: "2.0", id: rpc.id, result: {} });
      if (rpc.method === "tools/list") {
        return response({ jsonrpc: "2.0", id: rpc.id, result: { tools: TOOL_DEFINITIONS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) } });
      }
      if (rpc.method === "tools/call") {
        const name = params.name;
        const tool = TOOL_DEFINITIONS.find((item) => item.name === name);
        if (!tool) return response(rpcError(rpc.id, -32602, "Unknown tool", { tool: name }));
        if (!hasScope(identity, tool.scope)) return response({ jsonrpc: "2.0", id: rpc.id, result: { isError: true, content: [{ type: "text", text: "insufficient_scope" }] } });
        const args = params.arguments ?? {};
        const argumentError = validateArguments(tool.inputSchema, args);
        if (argumentError) return response(rpcError(rpc.id, -32602, "Invalid tool arguments", { detail: argumentError }));
        const service = services[tool.service];
        if (typeof service !== "function") return response({ jsonrpc: "2.0", id: rpc.id, result: { isError: true, content: [{ type: "text", text: "tool_unavailable" }] } }, 200);
        try {
          const result = await service({ tenantId: identity.tenantId, scopes: identity.scopes || [] }, args);
          return response({ jsonrpc: "2.0", id: rpc.id, result: { isError: false, content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result } });
        } catch (error) {
          return response({ jsonrpc: "2.0", id: rpc.id, result: { isError: true, content: [{ type: "text", text: error?.message || "tool_execution_failed" }] } });
        }
      }
      return response(rpcError(rpc.id, -32601, "Method not found"), 200);
    } catch (error) {
      if (error instanceof SyntaxError) return response(rpcError(null, -32700, "Parse error"), 400);
      return response({ error: "mcp_server_error" }, 500);
    }
  };
}

export { TOOL_DEFINITIONS };
