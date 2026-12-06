import { authenticateRequest } from "./api-keys.js";
import { handleAgentRequest, discoverAgents, getAgent } from "./agent-registry.js";
import { handleMessageRequest, createMessage } from "./message-api.js";
import { handleA2ATaskRequest, submitTask } from "./a2a-task-api.js";
import { handleUsageRequest, getUsageSummary } from "./usage-metering.js";
import { createMcpHandler } from "./mcp-server.js";

const API_PREFIX = "/v1/";
const MCP_PATH = "/mcp";
const SESSION_PATH = /^\/v1\/sessions\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})(?:\/(heartbeat|events|close|stream))?$/;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  }});
}
function hasScope(identity, scope) {
  return (identity.scopes || []).some((value) => value === "*" || value === scope);
}
async function handleSessionRequest(request, env, identity) {
  const url = new URL(request.url);
  const match = SESSION_PATH.exec(url.pathname);
  if (!match) return json({ error: "not_found" }, 404);
  if (!env.AGENT_SESSIONS || typeof env.AGENT_SESSIONS.idFromName !== "function") return json({ error: "session_service_unavailable" }, 503);
  const sessionId = match[1];
  const action = match[2] || "session";
  const required = request.method === "GET" ? "sessions:read" : "sessions:write";
  if (!hasScope(identity, required)) return json({ error: "insufficient_scope" }, 403);

  let agentId = request.headers.get("x-a2a-agent-id");
  let bodyText;
  if (action === "session" && request.method === "POST") {
    try {
      bodyText = await request.text();
      if (new TextEncoder().encode(bodyText).byteLength > 16 * 1024) return json({ error: "request_too_large" }, 413);
      const body = JSON.parse(bodyText);
      agentId = body.agentId;
    } catch {
      return json({ error: "invalid_session_request" }, 400);
    }
  }
  if (typeof agentId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(agentId)) return json({ error: "agent_id_required" }, 400);
  const agent = await getAgent(env.A2A_HUB_DB, identity.tenantId, agentId);
  if (!agent || agent.status !== "active") return json({ error: "agent_not_active" }, 403);

  const objectName = "session:" + identity.tenantId + ":" + sessionId;
  const stub = env.AGENT_SESSIONS.get(env.AGENT_SESSIONS.idFromName(objectName));
  const headers = new Headers();
  headers.set("x-a2a-tenant-id", identity.tenantId);
  headers.set("x-a2a-agent-id", agentId);
  const contentType = request.headers.get("content-type");
  if (contentType) headers.set("content-type", contentType);
  const upgrade = request.headers.get("upgrade");
  if (upgrade) headers.set("upgrade", upgrade);
  const internalUrl = new URL(request.url);
  internalUrl.pathname = "/sessions/" + sessionId + (match[2] ? "/" + match[2] : "");
  const method = request.method;
  const body = bodyText !== undefined ? bodyText : (method === "GET" || method === "HEAD" ? undefined : await request.arrayBuffer());
  return stub.fetch(new Request(internalUrl, { method, headers, body }));
}

const mcpHandler = createMcpHandler({
  services: {
    discoverAgents: (identity, args) => discoverAgents(globalThis.__A2A_DB__, identity.tenantId, args.capability, args),
    sendMessage: (identity, args) => createMessage(globalThis.__A2A_DB__, identity, args),
    submitTask: (identity, args) => submitTask(globalThis.__A2A_DB__, identity, args),
    getUsageSummary: (identity) => getUsageSummary(globalThis.__A2A_DB__, identity.tenantId),
  },
});

export async function routeApiRequest(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, "");
  const isApi = path.startsWith(API_PREFIX) || path === MCP_PATH;
  if (!isApi) return null;
  if (!env.A2A_HUB_DB) return json({ error: "database_unavailable" }, 503);
  const auth = await authenticateRequest(request, env.A2A_HUB_DB);
  if (!auth.ok) return auth.response;
  const identity = auth.identity;

  if (path === "/v1/agents" || path.startsWith("/v1/agents/")) return handleAgentRequest(request, env.A2A_HUB_DB, identity);
  if (path === "/v1/messages" || path.startsWith("/v1/messages/")) return handleMessageRequest(request, env.A2A_HUB_DB, identity);
  if (path === "/v1/a2a/tasks" || path.startsWith("/v1/a2a/tasks/")) return handleA2ATaskRequest(request, env.A2A_HUB_DB, identity);
  if (path === "/v1/usage") return handleUsageRequest(request, env.A2A_HUB_DB, identity);
  if (path === MCP_PATH) {
    const handler = createMcpHandler({
      services: {
        discoverAgents: (authIdentity, args) => discoverAgents(env.A2A_HUB_DB, authIdentity.tenantId, args.capability, args),
        sendMessage: (authIdentity, args) => createMessage(env.A2A_HUB_DB, authIdentity, args),
        submitTask: (authIdentity, args) => submitTask(env.A2A_HUB_DB, authIdentity, args),
        getUsageSummary: (authIdentity) => getUsageSummary(env.A2A_HUB_DB, authIdentity.tenantId),
      },
    });
    return handler(request, identity);
  }
  if (path.startsWith("/v1/sessions/")) return handleSessionRequest(request, env, identity);
  return json({ error: "not_found" }, 404);
}
