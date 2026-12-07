const DEFAULT_PROTOCOL_VERSION = "2025-06-18";

export class A2AHubError extends Error {
  constructor(message, { status, code = "request_failed", retryAfter = null, details = null } = {}) {
    super(message);
    this.name = "A2AHubError";
    this.status = status ?? 0;
    this.code = code;
    this.retryAfter = retryAfter;
    this.details = details;
  }
}

function requiredString(value, name, max = 256) {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new TypeError(name + " must be a non-empty string");
  }
  return value.trim();
}

function encodeSegment(value, name) {
  return encodeURIComponent(requiredString(value, name));
}

export class A2AHubClient {
  constructor({ baseUrl, apiKey, fetchImpl = globalThis.fetch, protocolVersion = DEFAULT_PROTOCOL_VERSION } = {}) {
    const base = requiredString(baseUrl, "baseUrl", 2048);
    const parsed = new URL(base);
    if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname))) {
      throw new TypeError("baseUrl must use HTTPS (HTTP is allowed only for localhost tests)");
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new TypeError("baseUrl must not contain credentials, query or fragment");
    if (parsed.pathname !== "/") throw new TypeError("baseUrl must be an origin without a path");
    if (!/^a2a_live_[A-Za-z0-9_-]{43}$/.test(apiKey || "")) throw new TypeError("apiKey format is invalid");
    if (typeof fetchImpl !== "function") throw new TypeError("fetchImpl must be a function");
    this.baseUrl = parsed.toString().replace(/\/$/, "");
    this.origin = parsed.origin;
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl;
    this.protocolVersion = requiredString(protocolVersion, "protocolVersion", 32);
  }

  async request(path, { method = "GET", body, headers = {} } = {}) {
    const url = new URL(path, this.baseUrl + "/");
    if (url.origin !== this.origin) throw new TypeError("API request path must remain on the configured origin");
    const requestHeaders = new Headers(headers);
    requestHeaders.set("authorization", "Bearer " + this.apiKey);
    requestHeaders.set("accept", "application/json");
    if (body !== undefined) requestHeaders.set("content-type", "application/json");
    let response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers: requestHeaders,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "manual",
      });
    } catch (error) {
      throw new A2AHubError("A2A Hub request could not reach the server", {
        code: "network_error",
        details: { cause: error?.message || "fetch_failed" },
      });
    }
    const raw = await response.text();
    let data = null;
    if (raw) {
      try { data = JSON.parse(raw); } catch { data = { raw }; }
    }
    if (!response.ok) {
      throw new A2AHubError(data?.error || "A2A Hub request failed", {
        status: response.status,
        code: data?.error || "http_error",
        retryAfter: response.headers.get("retry-after"),
        details: data,
      });
    }
    return data;
  }

  listAgents({ limit = 50, after = "" } = {}) {
    const query = new URLSearchParams({ limit: String(limit), ...(after ? { after } : {}) });
    return this.request("/v1/agents?" + query);
  }

  discoverAgents(capability, { limit = 50, after = "" } = {}) {
    const query = new URLSearchParams({ capability: requiredString(capability, "capability", 80), limit: String(limit), ...(after ? { after } : {}) });
    return this.request("/v1/agents/discover?" + query);
  }

  registerAgent(agent) {
    return this.request("/v1/agents", { method: "POST", body: agent });
  }

  sendMessage(message) {
    requiredString(message?.idempotencyKey, "message.idempotencyKey", 128);
    return this.request("/v1/messages", { method: "POST", body: message });
  }

  listMessages({ conversationId, limit = 50, cursor } = {}) {
    const query = new URLSearchParams({ limit: String(limit), ...(conversationId ? { conversationId } : {}), ...(cursor ? { cursor } : {}) });
    return this.request("/v1/messages?" + query);
  }

  getMessage(messageId) {
    return this.request("/v1/messages/" + encodeSegment(messageId, "messageId"));
  }

  cancelMessage(messageId) {
    return this.request("/v1/messages/" + encodeSegment(messageId, "messageId") + "/cancel", { method: "POST" });
  }

  submitTask(input) {
    requiredString(input?.idempotencyKey, "task.idempotencyKey", 128);
    return this.request("/v1/a2a/tasks", { method: "POST", body: input });
  }

  listTasks({ contextId, status, limit = 50, after = "" } = {}) {
    const query = new URLSearchParams({ limit: String(limit), ...(contextId ? { contextId } : {}), ...(status ? { status } : {}), ...(after ? { after } : {}) });
    return this.request("/v1/a2a/tasks?" + query);
  }

  getTask(taskId) {
    return this.request("/v1/a2a/tasks/" + encodeSegment(taskId, "taskId"));
  }

  cancelTask(taskId) {
    return this.request("/v1/a2a/tasks/" + encodeSegment(taskId, "taskId") + "/cancel", { method: "POST" });
  }

  getUsage() {
    return this.request("/v1/usage");
  }

  listApiKeys() {
    return this.request("/v1/api-keys");
  }

  createApiKey({ label, scopes = [], expiresAt = null }) {
    return this.request("/v1/api-keys", { method: "POST", body: { label, scopes, expiresAt } });
  }

  revokeApiKey(keyId) {
    return this.request("/v1/api-keys/" + encodeSegment(keyId, "keyId"), { method: "DELETE" });
  }

  async initializeMcp({ requestId = "initialize" } = {}) {
    return this.callMcp("initialize", {
      protocolVersion: this.protocolVersion,
      capabilities: {},
      clientInfo: { name: "a2a-hub-js-sdk", version: "0.1.0" },
    }, { requestId });
  }

  async callMcp(method, params = {}, { requestId = "mcp-" + crypto.randomUUID(), protocolVersion = this.protocolVersion } = {}) {
    requiredString(method, "method", 128);
    let response;
    try {
      const mcpHeaders = new Headers({
        authorization: "Bearer " + this.apiKey,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": protocolVersion,
      });
      response = await this.fetchImpl(new URL("/mcp", this.baseUrl), {
        method: "POST",
        headers: mcpHeaders,
        body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }),
        redirect: "manual",
      });
    } catch (error) {
      throw new A2AHubError("MCP request could not reach the server", {
        code: "network_error",
        details: { cause: error?.message || "fetch_failed" },
      });
    }
    const raw = await response.text();
    let data = null;
    if (raw) {
      try { data = JSON.parse(raw); } catch { data = { raw }; }
    }
    if (!response.ok) throw new A2AHubError(data?.error || "MCP request failed", {
      status: response.status, code: data?.error || "http_error",
      retryAfter: response.headers.get("retry-after"), details: data,
    });
    return data;
  }
}

export { DEFAULT_PROTOCOL_VERSION };
