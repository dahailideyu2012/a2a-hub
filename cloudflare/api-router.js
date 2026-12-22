import { authenticateRequest, handleApiKeyRequest, issueApiKey, listApiKeys, revokeApiKey, revokeApiKeys } from "./api-keys.js";
import { handleApiKeyRotationRequest } from "./api-key-rotation.js";
import { markStaleAgentsUnavailable } from "./agent-lifecycle-operations.js";
import { recoverTenantExpiredTaskExecutions } from "./tenant-task-recovery.js";
import { listDeadLetterDeliveries, requeueDeadLetterDelivery } from "./message-dead-letter-operations.js";
import { getApiKeySecurityPosture } from "./api-key-security-posture.js";
import { getAutomationLaneOperationsSnapshot } from "./scheduler-lane-operations.js";
import { consumeRateLimit } from "./rate-limit.js";
import { handleAgentRequest, discoverAgents, getAgent } from "./agent-registry.js";
import { getAgentRegistryStatusSummary, getAgentRegistryCreatedDaily, getAgentRegistryActivityDaily, getAgentRegistryEndpointCoverage, getAgentRegistryAgeSummary, getAgentRegistryLastUpdateAgeSummary, getAgentRegistryEndpointCoverageDaily } from "./agent-registry-analytics.js";
import { handleMessageRequest, createMessage } from "./message-api.js";
import { handleA2ATaskRequest, submitTask } from "./a2a-task-api.js";
import { handleUsageRequest, handleAgentUsageRequest, handleAgentUsageEventsRequest, handleAgentUsageDailyRequest, handleApiKeyUsageDailyRequest, handleApiKeyUsageSummaryRequest, handleApiKeyUsageEventsRequest, handleApiKeyUsageEventDetailRequest, handleAgentUsageEventDetailRequest, getUsageSummary, getUsageEvent, getAgentUsageDailySeries, getApiKeyUsageDailySeries, listApiKeyUsageEvents, getApiKeyUsageEvent, getAgentUsageEvent, getUsageDailySummary, getUsageEventTypeSummary, getUsageHourlySummary, getUsageAgentSummary, getUsageApiKeySummary } from "./usage-metering.js";
import { handleAuditRequest, getAuditEvent, getAuditDailySummary, getAuditActorSummary, getAuditResourceSummary, getAuditOutcomeSummary, getAuditTopActions } from "./api-key-audit.js";
import { getAuditOutcomeDaily, getAuditResourceTypeDaily, getAuditFailureAgeSummary } from "./audit-analytics.js";
import { getAuditActionRiskDaily, getAuditActionRiskSummary, getAuditResourceRiskSummary } from "./audit-risk-analytics.js";
import { getAuditRiskHourly, getAuditActionResourceRiskSummary, getAuditRiskOutcomeSummary } from "./audit-risk-dimensions.js";
import {
  handleBillingReadRequest, listBillingInvoices, getBillingInvoice, getBillingInvoiceSummary,
  listBillingProviderEvents, getBillingProviderEvent, getBillingProviderEventSummary, getBillingProviderEventDailySummary, listBillingSubscriptions, getBillingSubscription, getBillingSubscriptionSummary,
} from "./subscription-billing.js";
import { handleSubscriptionLifecycleRequest, handleSubscriptionEventHistoryRequest, getSubscriptionEvent, listSubscriptionEvents } from "./subscription-lifecycle.js";
import { getSubscriptionEventDailySummary, getSubscriptionTransitionSummary, getSubscriptionEventTypeSummary } from "./subscription-event-analytics.js";
import { handleUsageDailyCsvExport } from "./usage-daily-export.js";
import { handleBillingWebhook } from "./billing-webhook.js";
import { getInvoiceCollectionDaily, getInvoicePaymentLatency, getInvoiceCollectionRate, getSubscriptionRenewalHorizon, getSubscriptionCreatedDaily, getBillingProviderFailureDaily } from "./billing-analytics.js";
import { getApiKeyExpiryHorizon, getApiKeyAgeSummary, getApiKeyScopeDistribution, getApiKeyLastUsedHorizon, getApiKeyCreatedDaily, getApiKeyRevocationDaily } from "./api-key-analytics.js";
import { getTaskStatusSummary, getTaskCreatedDaily, getTaskCompletionLatency, getTaskOpenAgeSummary, getTaskFailureDaily, getTaskCompletionSla, getTaskOutboxStatusSummary, getTaskOutboxDaily, getTaskExecutionLeaseSummary } from "./task-analytics.js";
import { getTaskOutboxDispatchLatencyDaily, getTaskOutboxRetryBucketSummary, getTaskTerminalOutcomeDaily } from "./task-dispatch-analytics.js";
import { getMessageStatusSummary, getMessageCreatedDaily, getMessageDeliveryHealth } from "./message-analytics.js";
import { getMessageDeliveryAgeSummary, getMessageDeliveryRetryBuckets, getMessageDeliveryUpdatesDaily } from "./message-delivery-operations.js";
import { getMessageConversationVolumeDaily, getMessageRecipientCoverageSummary, getMessageRecordUpdateLatencyDaily } from "./message-conversation-analytics.js";
import { getMessageSenderActivityDaily, getMessageConversationSizeBuckets, getMessageParticipantReachSummary } from "./message-participation-analytics.js";
import { createMcpHandler } from "./mcp-server.js";

const API_PREFIX = "/v1/";
const MCP_PATH = "/mcp";
const SESSION_PATH = /^\/v1\/sessions\/([^/]+)(?:\/(heartbeat|events|close|stream))?$/;

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), { status, headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff", ...extraHeaders,
  }});
}
function hasScope(identity, scope) {
  return (identity.scopes || []).some((value) => value === "*" || value === scope);
}
function operationQuery(url, allowed) {
  const result = {};
  for (const [key, value] of url.searchParams) {
    if (!allowed.includes(key) || Object.hasOwn(result, key) || value === "") throw new TypeError("query is invalid");
    result[key] = value;
  }
  return result;
}
function operationInteger(value, fallback, name, min, max) {
  if (value === undefined) return fallback;
  if (!/^[0-9]+$/.test(value)) throw new TypeError(name + " is invalid");
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) throw new RangeError(name + " is out of range");
  return number;
}
async function operationBody(request) {
  if (!(request.headers.get("content-type") || "").toLowerCase().includes("application/json")) throw new TypeError("JSON content type is required");
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > 4096) throw new RangeError("request_too_large");
  if (!raw) return {};
  const value = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("body must be an object");
  return value;
}
function operationError(error) {
  if (error instanceof TypeError || error instanceof SyntaxError || error instanceof RangeError) return json({ error: "invalid_request" }, 400);
  return json({ error: "api_service_unavailable" }, 503);
}
async function handleSessionRequest(request, env, identity) {
  const url = new URL(request.url);
  const match = SESSION_PATH.exec(url.pathname);
  if (!match) return json({ error: "not_found" }, 404);
  if (!env.AGENT_SESSIONS || typeof env.AGENT_SESSIONS.idFromName !== "function") return json({ error: "session_service_unavailable" }, 503);
  let sessionId;
  try { sessionId = decodeURIComponent(match[1]); } catch { return json({ error: "invalid_session_id" }, 400); }
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(sessionId)) return json({ error: "invalid_session_id" }, 400);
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

  const objectName = "session:" + encodeURIComponent(identity.tenantId) + ":" + encodeURIComponent(sessionId);
  const stub = env.AGENT_SESSIONS.get(env.AGENT_SESSIONS.idFromName(objectName));
  const headers = new Headers();
  headers.set("x-a2a-tenant-id", identity.tenantId);
  headers.set("x-a2a-agent-id", agentId);
  const contentType = request.headers.get("content-type");
  if (contentType) headers.set("content-type", contentType);
  const upgrade = request.headers.get("upgrade");
  if (upgrade) headers.set("upgrade", upgrade);
  const internalUrl = new URL(request.url);
  internalUrl.pathname = "/sessions/" + encodeURIComponent(sessionId) + (match[2] ? "/" + match[2] : "");
  const method = request.method;
  const body = bodyText !== undefined ? bodyText : (method === "GET" || method === "HEAD" ? undefined : await request.arrayBuffer());
  return stub.fetch(new Request(internalUrl, { method, headers, body }));
}

export async function routeApiRequest(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, "");
  const isApi = path.startsWith(API_PREFIX) || path === MCP_PATH;
  if (!isApi) return null;
  if (!env.A2A_HUB_DB) return json({ error: "database_unavailable" }, 503);
  // Only the exact provider webhook endpoint uses timestamped HMAC auth.
  if (path === "/v1/billing/webhook") {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405, { allow: "POST" });
    return handleBillingWebhook(request, env.A2A_HUB_DB, env.BILLING_WEBHOOK_SECRET, env.BILLING_PROVIDER_NAME || "generic");
  }
  const auth = await authenticateRequest(request, env.A2A_HUB_DB);
  if (!auth.ok) return auth.response;
  const identity = auth.identity;
  const configuredLimit = Number(env.API_RATE_LIMIT_PER_MINUTE || 120);
  if (!Number.isSafeInteger(configuredLimit) || configuredLimit < 1) return json({ error: "rate_limit_config_invalid" }, 503);
  let rate;
  try {
    rate = await consumeRateLimit(env.A2A_HUB_DB, identity.tenantId, "api:v1", configuredLimit, 60);
  } catch {
    return json({ error: "rate_limit_service_unavailable" }, 503);
  }
  if (!rate.allowed) return json({ error: "rate_limit_exceeded", retryAfter: rate.retryAfter }, 429, {
    "retry-after": String(rate.retryAfter),
    "x-ratelimit-limit": String(rate.limit),
    "x-ratelimit-remaining": "0",
    "x-ratelimit-reset": String(rate.resetAt),
  });

  const route = async () => {
    if (path === "/v1/agents/operations/stale-sweep") {
      if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405, { allow: "POST" });
      if (!hasScope(identity, "operations:write")) return json({ error: "insufficient_scope" }, 403);
      try { const body = await operationBody(request); if (Object.keys(body).some((key) => !["staleAfterSeconds","limit"].includes(key))) throw new TypeError("body fields are invalid"); return json(await markStaleAgentsUnavailable(env.A2A_HUB_DB,identity.tenantId,{now:Math.floor(Date.now()/1000),staleAfterSeconds:body.staleAfterSeconds??300,limit:body.limit??100})); }
      catch (error) { return operationError(error); }
    }
    if (path === "/v1/a2a/tasks/operations/recover-expired") {
      if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405, { allow: "POST" });
      if (!hasScope(identity, "operations:write")) return json({ error: "insufficient_scope" }, 403);
      try { const body = await operationBody(request); if (Object.keys(body).some((key) => !["limit","maxExecutionAttempts"].includes(key))) throw new TypeError("body fields are invalid"); return json(await recoverTenantExpiredTaskExecutions(env.A2A_HUB_DB,identity.tenantId,{now:Math.floor(Date.now()/1000),limit:body.limit??50,maxExecutionAttempts:body.maxExecutionAttempts??8})); }
      catch (error) { return operationError(error); }
    }
    if (path === "/v1/messages/dead-letters") {
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { allow: "GET" });
      if (!hasScope(identity, "operations:read")) return json({ error: "insufficient_scope" }, 403);
      try { const q=operationQuery(url,["limit","after"]); return json(await listDeadLetterDeliveries(env.A2A_HUB_DB,identity.tenantId,{limit:operationInteger(q.limit,50,"limit",1,100),after:q.after??""})); }
      catch (error) { return operationError(error); }
    }
    const deadLetterRequeueMatch = /^\/v1\/messages\/dead-letters\/([^/]+)\/requeue$/.exec(path);
    if (deadLetterRequeueMatch) {
      if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405, { allow: "POST" });
      if (!hasScope(identity, "operations:write")) return json({ error: "insufficient_scope" }, 403);
      let outboxId; try { outboxId=decodeURIComponent(deadLetterRequeueMatch[1]); } catch { return json({ error: "invalid_outbox_id" }, 400); }
      try { return json(await requeueDeadLetterDelivery(env.A2A_HUB_DB,identity.tenantId,outboxId)); }
      catch (error) { return operationError(error); }
    }
    if (path === "/v1/api-keys/security-posture") {
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { allow: "GET" });
      if (!hasScope(identity, "operations:read")) return json({ error: "insufficient_scope" }, 403);
      try { const q=operationQuery(url,["staleAfterSeconds"]); return json(await getApiKeySecurityPosture(env.A2A_HUB_DB,identity.tenantId,{now:Math.floor(Date.now()/1000),staleAfterSeconds:operationInteger(q.staleAfterSeconds,90*86400,"staleAfterSeconds",86400,366*86400)})); }
      catch (error) { return operationError(error); }
    }
    if (path === "/v1/operations/scheduler/lanes") {
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { allow: "GET" });
      if (!hasScope(identity, "operations:read")) return json({ error: "insufficient_scope" }, 403);
      try { const q=operationQuery(url,["staleLeaseGraceSeconds"]); return json(await getAutomationLaneOperationsSnapshot(env.A2A_HUB_DB,identity.tenantId?{now:Math.floor(Date.now()/1000),staleLeaseGraceSeconds:operationInteger(q.staleLeaseGraceSeconds,0,"staleLeaseGraceSeconds",0,86400)}:{})); }
      catch (error) { return operationError(error); }
    }
    const rotateKeyMatch = /^\/v1\/api-keys\/([^/]+)\/rotate$/.exec(path);
    if (rotateKeyMatch) {
      let keyId;
      try { keyId = decodeURIComponent(rotateKeyMatch[1]); } catch { return json({ error: "invalid_api_key_id" }, 400); }
      return handleApiKeyRotationRequest(request, env.A2A_HUB_DB, identity, keyId);
    }
    const apiKeyUsageEventDetailMatch = /^\/v1\/api-keys\/([^/]+)\/usage\/events\/([^/]+)$/.exec(path);
    if (apiKeyUsageEventDetailMatch) return handleApiKeyUsageEventDetailRequest(request, env.A2A_HUB_DB, identity, apiKeyUsageEventDetailMatch[1], apiKeyUsageEventDetailMatch[2]);
    const apiKeyUsageEventsMatch = /^\/v1\/api-keys\/([^/]+)\/usage\/events$/.exec(path);
    if (apiKeyUsageEventsMatch) return handleApiKeyUsageEventsRequest(request, env.A2A_HUB_DB, identity, apiKeyUsageEventsMatch[1]);
    const apiKeyUsageSummaryMatch = /^\/v1\/api-keys\/([^/]+)\/usage\/summary$/.exec(path);
    if (apiKeyUsageSummaryMatch) return handleApiKeyUsageSummaryRequest(request, env.A2A_HUB_DB, identity, apiKeyUsageSummaryMatch[1]);
    const apiKeyDailyCsvMatch = /^\/v1\/api-keys\/([^/]+)\/usage\/daily\/export\.csv$/.exec(path);
    if (apiKeyDailyCsvMatch) return handleUsageDailyCsvExport(request, env.A2A_HUB_DB, identity, "api_key", apiKeyDailyCsvMatch[1]);
    const apiKeyUsageDailyMatch = /^\/v1\/api-keys\/([^/]+)\/usage\/daily$/.exec(path);
    if (apiKeyUsageDailyMatch) return handleApiKeyUsageDailyRequest(request, env.A2A_HUB_DB, identity, apiKeyUsageDailyMatch[1]);
    if (path === "/v1/api-keys" || path.startsWith("/v1/api-keys/")) return handleApiKeyRequest(request, env.A2A_HUB_DB, identity);
    const agentDailyCsvMatch = /^\/v1\/agents\/([^/]+)\/usage\/daily\/export\.csv$/.exec(path);
    if (agentDailyCsvMatch) return handleUsageDailyCsvExport(request, env.A2A_HUB_DB, identity, "agent", agentDailyCsvMatch[1]);
    const agentUsageDailyMatch = /^\/v1\/agents\/([^/]+)\/usage\/daily$/.exec(path);
    if (agentUsageDailyMatch) return handleAgentUsageDailyRequest(request, env.A2A_HUB_DB, identity, agentUsageDailyMatch[1]);
    const agentUsageEventDetailMatch = /^\/v1\/agents\/([^/]+)\/usage\/events\/([^/]+)$/.exec(path);
    if (agentUsageEventDetailMatch) return handleAgentUsageEventDetailRequest(request, env.A2A_HUB_DB, identity, agentUsageEventDetailMatch[1], agentUsageEventDetailMatch[2]);
    const agentUsageEventsMatch = /^\/v1\/agents\/([^/]+)\/usage\/events$/.exec(path);
    if (agentUsageEventsMatch) return handleAgentUsageEventsRequest(request, env.A2A_HUB_DB, identity, agentUsageEventsMatch[1]);
    const agentUsageMatch = /^\/v1\/agents\/([^/]+)\/usage$/.exec(path);
    if (agentUsageMatch) return handleAgentUsageRequest(request, env.A2A_HUB_DB, identity, agentUsageMatch[1]);
    if (path === "/v1/agents" || path.startsWith("/v1/agents/")) return handleAgentRequest(request, env.A2A_HUB_DB, identity);
    if (path === "/v1/messages" || path.startsWith("/v1/messages/")) return handleMessageRequest(request, env.A2A_HUB_DB, identity);
    if (path === "/v1/a2a/tasks" || path.startsWith("/v1/a2a/tasks/")) return handleA2ATaskRequest(request, env.A2A_HUB_DB, identity);
    if (path === "/v1/usage/daily/export.csv") return handleUsageDailyCsvExport(request, env.A2A_HUB_DB, identity, "tenant");
    if (path === "/v1/usage" || path === "/v1/usage/events" || path === "/v1/usage/daily") return handleUsageRequest(request, env.A2A_HUB_DB, identity);
    if (path === "/v1/audit/events" || path === "/v1/audit/events/export.csv") return handleAuditRequest(request, env.A2A_HUB_DB, identity);
    if (path === "/v1/billing/subscription-events") return handleSubscriptionEventHistoryRequest(request, env.A2A_HUB_DB, identity);
    if (path === "/v1/billing/subscriptions" || path === "/v1/billing/subscriptions/summary" || (path.startsWith("/v1/billing/subscriptions/") && !path.slice("/v1/billing/subscriptions/".length).includes("/"))) return handleBillingReadRequest(request, env.A2A_HUB_DB, identity);
    if (path.startsWith("/v1/billing/subscriptions/")) return handleSubscriptionLifecycleRequest(request, env.A2A_HUB_DB, identity);
    if (path === "/v1/billing/subscription" || path === "/v1/billing/invoices" || path.startsWith("/v1/billing/invoices/") || path === "/v1/billing/events") return handleBillingReadRequest(request, env.A2A_HUB_DB, identity);
    if (path === MCP_PATH) {
      const handler = createMcpHandler({
        services: {
          discoverAgents: (authIdentity, args) => discoverAgents(env.A2A_HUB_DB, authIdentity.tenantId, args.capability, args),
          getAgentRegistryStatusSummary: (authIdentity) => {
            if (!hasScope(authIdentity, "agents:read")) throw new Error("insufficient_scope");
            return getAgentRegistryStatusSummary(env.A2A_HUB_DB, authIdentity.tenantId);
          },
          getAgentRegistryEndpointCoverage: (authIdentity) => {
            if (!hasScope(authIdentity, "agents:read")) throw new Error("insufficient_scope");
            return getAgentRegistryEndpointCoverage(env.A2A_HUB_DB, authIdentity.tenantId);
          },
          getAgentRegistryCreatedDaily: (authIdentity, args) => {
            if (!hasScope(authIdentity, "agents:read")) throw new Error("insufficient_scope");
            return getAgentRegistryCreatedDaily(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getAgentRegistryActivityDaily: (authIdentity, args) => {
            if (!hasScope(authIdentity, "agents:read")) throw new Error("insufficient_scope");
            return getAgentRegistryActivityDaily(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getAgentRegistryAgeSummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "agents:read")) throw new Error("insufficient_scope");
            return getAgentRegistryAgeSummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getAgentRegistryLastUpdateAgeSummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "agents:read")) throw new Error("insufficient_scope");
            return getAgentRegistryLastUpdateAgeSummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getAgentRegistryEndpointCoverageDaily: (authIdentity, args) => {
            if (!hasScope(authIdentity, "agents:read")) throw new Error("insufficient_scope");
            return getAgentRegistryEndpointCoverageDaily(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          sendMessage: (authIdentity, args) => createMessage(env.A2A_HUB_DB, authIdentity, args),
          submitTask: (authIdentity, args) => submitTask(env.A2A_HUB_DB, authIdentity, args),
          listApiKeys: (authIdentity, args) => {
            if (!hasScope(authIdentity, "keys:read")) throw new Error("insufficient_scope");
            return listApiKeys(env.A2A_HUB_DB, authIdentity.tenantId, {
              status: args.status ?? "", scope: args.scope ?? "", limit: args.limit ?? 50,
              after: args.after ?? "", createdSince: args.createdSince, createdUntil: args.createdUntil,
            });
          },
          createApiKey: async (authIdentity, args) => {
            const requestedScopes = args.scopes ?? [];
            const canDelegate = (authIdentity.scopes || []).some((scope) => scope === "*" || scope === "keys:admin");
            if (!canDelegate && requestedScopes.some((scope) => scope === "*" || !(authIdentity.scopes || []).includes(scope))) {
              throw new Error("scope_escalation_denied");
            }
            return issueApiKey(env.A2A_HUB_DB, {
              tenantId: authIdentity.tenantId, label: args.label, scopes: requestedScopes,
              expiresAt: args.expiresAt ?? null, actorKeyId: authIdentity.keyId ?? null,
            });
          },
          revokeApiKey: async (authIdentity, args) => {
            const reasonCode = args.reasonCode ?? "unspecified";
            const revoked = await revokeApiKey(env.A2A_HUB_DB, authIdentity.tenantId, args.keyId, authIdentity.keyId ?? null, Math.floor(Date.now() / 1000), reasonCode);
            return revoked ? { status: "revoked", reasonCode } : { notFound: true };
          },
          revokeApiKeys: async (authIdentity, args) => {
            const reasonCode = args.reasonCode ?? "unspecified";
            return { ...(await revokeApiKeys(env.A2A_HUB_DB, authIdentity.tenantId, args.keyIds, authIdentity.keyId ?? null, Math.floor(Date.now() / 1000), reasonCode)), reasonCode };
          },
          listBillingSubscriptions: (authIdentity, args) => {
            if (!hasScope(authIdentity, "billing:read")) throw new Error("insufficient_scope");
            return listBillingSubscriptions(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getBillingSubscription: (authIdentity, args) => {
            if (!hasScope(authIdentity, "billing:read")) throw new Error("insufficient_scope");
            return getBillingSubscription(env.A2A_HUB_DB, authIdentity.tenantId, args.subscriptionId);
          },
          getBillingSubscriptionSummary: (authIdentity) => {
            if (!hasScope(authIdentity, "billing:read")) throw new Error("insufficient_scope");
            return getBillingSubscriptionSummary(env.A2A_HUB_DB, authIdentity.tenantId);
          },
          listBillingInvoices: (authIdentity, args) => {
            if (!hasScope(authIdentity, "billing:read")) throw new Error("insufficient_scope");
            return listBillingInvoices(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getBillingInvoice: (authIdentity, args) => {
            if (!hasScope(authIdentity, "billing:read")) throw new Error("insufficient_scope");
            return getBillingInvoice(env.A2A_HUB_DB, authIdentity.tenantId, args.invoiceId);
          },
          getBillingInvoiceSummary: (authIdentity) => {
            if (!hasScope(authIdentity, "billing:read")) throw new Error("insufficient_scope");
            return getBillingInvoiceSummary(env.A2A_HUB_DB, authIdentity.tenantId);
          },
          getInvoiceCollectionDaily: (authIdentity, args) => {
            if (!hasScope(authIdentity, "billing:read")) throw new Error("insufficient_scope");
            return getInvoiceCollectionDaily(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getInvoicePaymentLatency: (authIdentity, args) => {
            if (!hasScope(authIdentity, "billing:read")) throw new Error("insufficient_scope");
            return getInvoicePaymentLatency(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getInvoiceCollectionRate: (authIdentity, args) => {
            if (!hasScope(authIdentity, "billing:read")) throw new Error("insufficient_scope");
            return getInvoiceCollectionRate(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getSubscriptionRenewalHorizon: (authIdentity) => {
            if (!hasScope(authIdentity, "billing:read")) throw new Error("insufficient_scope");
            return getSubscriptionRenewalHorizon(env.A2A_HUB_DB, authIdentity.tenantId);
          },
          getSubscriptionEventDailySummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "billing:read")) throw new Error("insufficient_scope");
            return getSubscriptionEventDailySummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getSubscriptionTransitionSummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "billing:read")) throw new Error("insufficient_scope");
            return getSubscriptionTransitionSummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getSubscriptionEventTypeSummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "billing:read")) throw new Error("insufficient_scope");
            return getSubscriptionEventTypeSummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getSubscriptionCreatedDaily: (authIdentity, args) => {
            if (!hasScope(authIdentity, "billing:read")) throw new Error("insufficient_scope");
            return getSubscriptionCreatedDaily(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getBillingProviderFailureDaily: (authIdentity, args) => {
            if (!hasScope(authIdentity, "billing:read")) throw new Error("insufficient_scope");
            return getBillingProviderFailureDaily(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getApiKeyExpiryHorizon: (authIdentity) => {
            if (!hasScope(authIdentity, "keys:read")) throw new Error("insufficient_scope");
            return getApiKeyExpiryHorizon(env.A2A_HUB_DB, authIdentity.tenantId);
          },
          getApiKeyAgeSummary: (authIdentity) => {
            if (!hasScope(authIdentity, "keys:read")) throw new Error("insufficient_scope");
            return getApiKeyAgeSummary(env.A2A_HUB_DB, authIdentity.tenantId);
          },
          getApiKeyScopeDistribution: (authIdentity) => {
            if (!hasScope(authIdentity, "keys:read")) throw new Error("insufficient_scope");
            return getApiKeyScopeDistribution(env.A2A_HUB_DB, authIdentity.tenantId);
          },
          getApiKeyLastUsedHorizon: (authIdentity) => {
            if (!hasScope(authIdentity, "keys:read")) throw new Error("insufficient_scope");
            return getApiKeyLastUsedHorizon(env.A2A_HUB_DB, authIdentity.tenantId);
          },
          getApiKeyCreatedDaily: (authIdentity, args) => {
            if (!hasScope(authIdentity, "keys:read")) throw new Error("insufficient_scope");
            return getApiKeyCreatedDaily(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getApiKeyRevocationDaily: (authIdentity, args) => {
            if (!hasScope(authIdentity, "audit:read")) throw new Error("insufficient_scope");
            return getApiKeyRevocationDaily(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getTaskStatusSummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "tasks:read")) throw new Error("insufficient_scope");
            return getTaskStatusSummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getTaskCreatedDaily: (authIdentity, args) => {
            if (!hasScope(authIdentity, "tasks:read")) throw new Error("insufficient_scope");
            return getTaskCreatedDaily(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getTaskCompletionLatency: (authIdentity, args) => {
            if (!hasScope(authIdentity, "tasks:read")) throw new Error("insufficient_scope");
            return getTaskCompletionLatency(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getTaskOpenAgeSummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "tasks:read")) throw new Error("insufficient_scope");
            return getTaskOpenAgeSummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getTaskFailureDaily: (authIdentity, args) => {
            if (!hasScope(authIdentity, "tasks:read")) throw new Error("insufficient_scope");
            return getTaskFailureDaily(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getTaskCompletionSla: (authIdentity, args) => {
            if (!hasScope(authIdentity, "tasks:read")) throw new Error("insufficient_scope");
            return getTaskCompletionSla(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getTaskOutboxStatusSummary: (authIdentity) => {
            if (!hasScope(authIdentity, "tasks:read")) throw new Error("insufficient_scope");
            return getTaskOutboxStatusSummary(env.A2A_HUB_DB, authIdentity.tenantId);
          },
          getTaskOutboxDaily: (authIdentity, args) => {
            if (!hasScope(authIdentity, "tasks:read")) throw new Error("insufficient_scope");
            return getTaskOutboxDaily(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getTaskExecutionLeaseSummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "tasks:read")) throw new Error("insufficient_scope");
            return getTaskExecutionLeaseSummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getTaskOutboxDispatchLatencyDaily: (authIdentity, args) => {
            if (!hasScope(authIdentity, "tasks:read")) throw new Error("insufficient_scope");
            return getTaskOutboxDispatchLatencyDaily(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getTaskOutboxRetryBucketSummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "tasks:read")) throw new Error("insufficient_scope");
            return getTaskOutboxRetryBucketSummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getTaskTerminalOutcomeDaily: (authIdentity, args) => {
            if (!hasScope(authIdentity, "tasks:read")) throw new Error("insufficient_scope");
            return getTaskTerminalOutcomeDaily(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getMessageStatusSummary: (authIdentity) => {
            if (!hasScope(authIdentity, "messages:read")) throw new Error("insufficient_scope");
            return getMessageStatusSummary(env.A2A_HUB_DB, authIdentity.tenantId);
          },
          getMessageCreatedDaily: (authIdentity, args) => {
            if (!hasScope(authIdentity, "messages:read")) throw new Error("insufficient_scope");
            return getMessageCreatedDaily(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getMessageDeliveryHealth: (authIdentity, args) => {
            if (!hasScope(authIdentity, "messages:read")) throw new Error("insufficient_scope");
            return getMessageDeliveryHealth(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getMessageDeliveryAgeSummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "messages:read")) throw new Error("insufficient_scope");
            return getMessageDeliveryAgeSummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getMessageDeliveryRetryBuckets: (authIdentity, args) => {
            if (!hasScope(authIdentity, "messages:read")) throw new Error("insufficient_scope");
            return getMessageDeliveryRetryBuckets(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getMessageDeliveryUpdatesDaily: (authIdentity, args) => {
            if (!hasScope(authIdentity, "messages:read")) throw new Error("insufficient_scope");
            return getMessageDeliveryUpdatesDaily(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getMessageConversationVolumeDaily: (authIdentity, args) => {
            if (!hasScope(authIdentity, "messages:read")) throw new Error("insufficient_scope");
            return getMessageConversationVolumeDaily(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getMessageRecipientCoverageSummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "messages:read")) throw new Error("insufficient_scope");
            return getMessageRecipientCoverageSummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getMessageRecordUpdateLatencyDaily: (authIdentity, args) => {
            if (!hasScope(authIdentity, "messages:read")) throw new Error("insufficient_scope");
            return getMessageRecordUpdateLatencyDaily(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getMessageSenderActivityDaily: (authIdentity, args) => {
            if (!hasScope(authIdentity, "messages:read")) throw new Error("insufficient_scope");
            return getMessageSenderActivityDaily(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getMessageConversationSizeBuckets: (authIdentity, args) => {
            if (!hasScope(authIdentity, "messages:read")) throw new Error("insufficient_scope");
            return getMessageConversationSizeBuckets(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getMessageParticipantReachSummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "messages:read")) throw new Error("insufficient_scope");
            return getMessageParticipantReachSummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getBillingProviderEventSummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "billing:read")) throw new Error("insufficient_scope");
            return getBillingProviderEventSummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getBillingProviderEventDailySummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "billing:read")) throw new Error("insufficient_scope");
            return getBillingProviderEventDailySummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getBillingProviderEvent: (authIdentity, args) => {
            if (!hasScope(authIdentity, "billing:read")) throw new Error("insufficient_scope");
            return getBillingProviderEvent(env.A2A_HUB_DB, authIdentity.tenantId, args.eventId);
          },
          listBillingProviderEvents: (authIdentity, args) => {
            if (!hasScope(authIdentity, "billing:read")) throw new Error("insufficient_scope");
            return listBillingProviderEvents(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getAgentUsageDailySeries: (authIdentity, args) => {
            if (!hasScope(authIdentity, "agents:read") || !hasScope(authIdentity, "usage:read")) throw new Error("insufficient_scope");
            return getAgentUsageDailySeries(env.A2A_HUB_DB, authIdentity.tenantId, args.agentId, {
              since: args.since, until: args.until, eventType: args.eventType ?? "",
            });
          },
          getApiKeyUsageDailySeries: (authIdentity, args) => {
            if (!hasScope(authIdentity, "keys:read") || !hasScope(authIdentity, "usage:read")) throw new Error("insufficient_scope");
            return getApiKeyUsageDailySeries(env.A2A_HUB_DB, authIdentity.tenantId, args.apiKeyId, {
              since: args.since, until: args.until, eventType: args.eventType ?? "",
            });
          },

          listSubscriptionEvents: (authIdentity, args) => {
            if (!hasScope(authIdentity, "billing:read")) throw new Error("insufficient_scope");
            return listSubscriptionEvents(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getSubscriptionEvent: (authIdentity, args) => {
            if (!hasScope(authIdentity, "billing:read")) throw new Error("insufficient_scope");
            return getSubscriptionEvent(env.A2A_HUB_DB, authIdentity.tenantId, args.eventId);
          },
          getAuditEvent: (authIdentity, args) => {
            if (!hasScope(authIdentity, "audit:read")) throw new Error("insufficient_scope");
            return getAuditEvent(env.A2A_HUB_DB, authIdentity.tenantId, args.eventId);
          },
          getAuditDailySummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "audit:read")) throw new Error("insufficient_scope");
            return getAuditDailySummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getAuditActorSummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "audit:read")) throw new Error("insufficient_scope");
            return getAuditActorSummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getAuditResourceSummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "audit:read")) throw new Error("insufficient_scope");
            return getAuditResourceSummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getAuditOutcomeSummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "audit:read")) throw new Error("insufficient_scope");
            return getAuditOutcomeSummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getAuditTopActions: (authIdentity, args) => {
            if (!hasScope(authIdentity, "audit:read")) throw new Error("insufficient_scope");
            return getAuditTopActions(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getAuditOutcomeDaily: (authIdentity, args) => {
            if (!hasScope(authIdentity, "audit:read")) throw new Error("insufficient_scope");
            return getAuditOutcomeDaily(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getAuditResourceTypeDaily: (authIdentity, args) => {
            if (!hasScope(authIdentity, "audit:read")) throw new Error("insufficient_scope");
            return getAuditResourceTypeDaily(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getAuditFailureAgeSummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "audit:read")) throw new Error("insufficient_scope");
            return getAuditFailureAgeSummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getAuditActionRiskDaily: (authIdentity, args) => {
            if (!hasScope(authIdentity, "audit:read")) throw new Error("insufficient_scope");
            return getAuditActionRiskDaily(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getAuditActionRiskSummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "audit:read")) throw new Error("insufficient_scope");
            return getAuditActionRiskSummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getAuditResourceRiskSummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "audit:read")) throw new Error("insufficient_scope");
            return getAuditResourceRiskSummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getAuditRiskHourly: (authIdentity, args) => {
            if (!hasScope(authIdentity, "audit:read")) throw new Error("insufficient_scope");
            return getAuditRiskHourly(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getAuditActionResourceRiskSummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "audit:read")) throw new Error("insufficient_scope");
            return getAuditActionResourceRiskSummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getAuditRiskOutcomeSummary: (authIdentity, args) => {
            if (!hasScope(authIdentity, "audit:read")) throw new Error("insufficient_scope");
            return getAuditRiskOutcomeSummary(env.A2A_HUB_DB, authIdentity.tenantId, args);
          },
          getUsageDailySummary: (authIdentity, args) => { if (!hasScope(authIdentity, "usage:read")) throw new Error("insufficient_scope"); return getUsageDailySummary(env.A2A_HUB_DB, authIdentity.tenantId, args); },
          getUsageEventTypeSummary: (authIdentity, args) => { if (!hasScope(authIdentity, "usage:read")) throw new Error("insufficient_scope"); return getUsageEventTypeSummary(env.A2A_HUB_DB, authIdentity.tenantId, args); },
          getUsageHourlySummary: (authIdentity, args) => { if (!hasScope(authIdentity, "usage:read")) throw new Error("insufficient_scope"); return getUsageHourlySummary(env.A2A_HUB_DB, authIdentity.tenantId, args); },
          getUsageAgentSummary: (authIdentity, args) => { if (!hasScope(authIdentity, "usage:read") || !hasScope(authIdentity, "agents:read")) throw new Error("insufficient_scope"); return getUsageAgentSummary(env.A2A_HUB_DB, authIdentity.tenantId, args); },
          getUsageApiKeySummary: (authIdentity, args) => { if (!hasScope(authIdentity, "usage:read") || !hasScope(authIdentity, "keys:read")) throw new Error("insufficient_scope"); return getUsageApiKeySummary(env.A2A_HUB_DB, authIdentity.tenantId, args); },
          getUsageSummary: (authIdentity) => getUsageSummary(env.A2A_HUB_DB, authIdentity.tenantId),
          getUsageEvent: (authIdentity, args) => {
            if (!hasScope(authIdentity, "usage:read")) throw new Error("insufficient_scope");
            return getUsageEvent(env.A2A_HUB_DB, authIdentity.tenantId, args.eventId);
          },
          getAgentUsageEvent: (authIdentity, args) => {
            if (!hasScope(authIdentity, "agents:read")) throw new Error("insufficient_scope");
            return getAgentUsageEvent(env.A2A_HUB_DB, authIdentity.tenantId, args.agentId, args.eventId);
          },
          listApiKeyUsageEvents: (authIdentity, args) => {
            if (!hasScope(authIdentity, "keys:read")) throw new Error("insufficient_scope");
            return listApiKeyUsageEvents(env.A2A_HUB_DB, authIdentity.tenantId, args.apiKeyId, {
              since: args.since, until: args.until, limit: args.limit, after: args.after ?? "", eventType: args.eventType ?? "",
            });
          },
          getApiKeyUsageEvent: (authIdentity, args) => {
            if (!hasScope(authIdentity, "keys:read")) throw new Error("insufficient_scope");
            return getApiKeyUsageEvent(env.A2A_HUB_DB, authIdentity.tenantId, args.apiKeyId, args.eventId);
          },
        },
      });
      return handler(request, identity);
    }
    if (path.startsWith("/v1/sessions/")) return handleSessionRequest(request, env, identity);
    return json({ error: "not_found" }, 404);
  };
  let response;
  try {
    response = await route();
  } catch {
    // Convert unexpected downstream failures into a controlled API response;
    // the rate-limit budget must remain observable on every routed response.
    response = json({ error: "api_service_unavailable" }, 503);
  }
  const headers = new Headers(response.headers);
  headers.set("x-ratelimit-limit", String(rate.limit));
  headers.set("x-ratelimit-remaining", String(rate.remaining));
  headers.set("x-ratelimit-reset", String(rate.resetAt));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}