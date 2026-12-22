import { routeApiRequest } from "./api-router.js";
import { AgentSessionCoordinator } from "./session-coordinator.js";
export { AgentSessionCoordinator };
export { TaskLeaseCoordinator } from "./task-lease-durable-object.js";

import { dispatchOutbox, handleDeliveryQueue } from "./delivery-queue.js";
import { dispatchTaskOutbox, handleTaskQueue, recoverStaleTaskExecutions } from "./task-queue.js";
import { cleanupRateLimits } from "./rate-limit.js";
import { tickAutomationScheduler } from "./unified-scheduler.js";
import { evaluateAutomationLaneAlerts } from "./scheduler-observability.js";

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

function safeHeaders(source) {
  const headers = new Headers(source);
  for (const name of HOP_BY_HOP_HEADERS) headers.delete(name);
  headers.delete("host");
  headers.delete("content-length");
  return headers;
}

function withSecurityHeaders(response, requestUrl) {
  const headers = new Headers(response.headers);
  headers.delete("server");
  headers.delete("x-powered-by");
  headers.set("x-content-type-options", "nosniff");
  headers.set("referrer-policy", "strict-origin-when-cross-origin");
  headers.set("x-frame-options", "DENY");
  headers.set("cache-control", "no-store");
  if (requestUrl.protocol === "https:") {
    headers.set("strict-transport-security", "max-age=31536000; includeSubDomains");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function readinessChecks(env) {
  return {
    d1: Boolean(env.A2A_HUB_DB && typeof env.A2A_HUB_DB.prepare === "function" && typeof env.A2A_HUB_DB.batch === "function"),
    agentSessions: Boolean(env.AGENT_SESSIONS && typeof env.AGENT_SESSIONS.idFromName === "function" && typeof env.AGENT_SESSIONS.get === "function"),
    deliveryQueue: Boolean(env.DELIVERY_QUEUE && typeof env.DELIVERY_QUEUE.send === "function"),
    taskQueue: Boolean(env.TASK_QUEUE && typeof env.TASK_QUEUE.send === "function"),
    deliveryHandler: Boolean(env.DELIVERY_HANDLER && typeof env.DELIVERY_HANDLER.fetch === "function"),
    taskHandler: Boolean(env.TASK_HANDLER && typeof env.TASK_HANDLER.fetch === "function"),
  };
}

export default {
  async scheduled(controller, env, ctx) {
    if (!env.A2A_HUB_DB) return;
    if (env.DELIVERY_QUEUE) ctx.waitUntil(dispatchOutbox(env.A2A_HUB_DB, env.DELIVERY_QUEUE));
    if (env.TASK_QUEUE) ctx.waitUntil((async () => {
      await recoverStaleTaskExecutions(env.A2A_HUB_DB);
      await dispatchTaskOutbox(env.A2A_HUB_DB, env.TASK_QUEUE);
    })());
    ctx.waitUntil(cleanupRateLimits(env.A2A_HUB_DB));
    ctx.waitUntil((async () => { await tickAutomationScheduler(env.A2A_HUB_DB); await evaluateAutomationLaneAlerts(env.A2A_HUB_DB); })());
  },

  async queue(batch, env) {
    if (batch.queue === "a2a-hub-task-execution") return handleTaskQueue(batch, env);
    return handleDeliveryQueue(batch, env);
  },

  async fetch(request, env) {
    const incoming = new URL(request.url);

    if (incoming.pathname === "/edge-health") {
      return json({ status: "ok", service: "a2a-hub-edge", originConfigured: Boolean(env.HUB_ORIGIN) });
    }

    if (incoming.pathname === "/edge-ready") {
      const checks = readinessChecks(env);
      const ready = Object.values(checks).every(Boolean);
      return json({ status: ready ? "ready" : "not_ready", service: "a2a-hub-edge", checks }, ready ? 200 : 503);
    }

    if (incoming.pathname.startsWith("/v1/") || incoming.pathname === "/mcp") {
      const apiResponse = await routeApiRequest(request, env);
      if (apiResponse) return withSecurityHeaders(apiResponse, incoming);
    }

    const configuredOrigin = env.HUB_ORIGIN;
    if (!configuredOrigin) {
      return json({ error: "edge_origin_not_configured" }, 503);
    }

    let origin;
    try {
      origin = new URL(configuredOrigin);
    } catch {
      return json({ error: "edge_origin_invalid" }, 503);
    }
    if (origin.protocol !== "https:" && origin.hostname !== "localhost" && origin.hostname !== "127.0.0.1") {
      return json({ error: "edge_origin_must_use_https" }, 503);
    }

    const declaredLength = request.headers.get("content-length");
    const maximum = Number.parseInt(env.MAX_REQUEST_BYTES || "2097152", 10);
    if (!Number.isSafeInteger(maximum) || maximum < 1) {
      return json({ error: "edge_request_limit_invalid" }, 503);
    }
    if (declaredLength !== null) {
      if (!/^\d+$/.test(declaredLength)) return json({ error: "invalid_content_length" }, 400);
      if (Number(declaredLength) > maximum) return json({ error: "request_too_large" }, 413);
    }

    const target = new URL(incoming.pathname + incoming.search, origin);
    const headers = safeHeaders(request.headers);
    headers.set("x-forwarded-host", incoming.host);
    headers.set("x-forwarded-proto", incoming.protocol.slice(0, -1));
    headers.set("x-a2a-edge-request-id", crypto.randomUUID());

    const upstreamRequest = new Request(target, {
      method: request.method,
      headers,
      body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
      duplex: request.method === "GET" || request.method === "HEAD" ? undefined : "half",
      redirect: "manual",
    });
    try {
      const upstream = await fetch(upstreamRequest);
      return withSecurityHeaders(upstream, incoming);
    } catch {
      return json({ error: "upstream_unavailable" }, 502);
    }
  },
};
