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
    if (spec.type === "array" && (!Array.isArray(actual) || (spec.maxItems !== undefined && actual.length > spec.maxItems) || (spec.minItems !== undefined && actual.length < spec.minItems) || (spec.uniqueItems && new Set(actual).size !== actual.length) || (spec.items?.type === "string" && actual.some((item) => typeof item !== "string" || (spec.items.maxLength && item.length > spec.items.maxLength) || (spec.items.minLength && item.length < spec.items.minLength))))) return "invalid array argument: " + key;
  }
  return null;
}

const TOOL_DEFINITIONS = [
  {
    name: "agents.usage_events.get",
    description: "Get one safe usage event for an Agent in the authenticated tenant.",
    inputSchema: { type: "object", properties: {
      agentId: { type: "string", minLength: 1, maxLength: 128 },
      eventId: { type: "string", minLength: 1, maxLength: 128 },
    }, required: ["agentId", "eventId"], additionalProperties: false },
    scope: "usage:read", service: "getAgentUsageEvent",
  },
  {
    name: "agents.discover",
    description: "Find active Agents registered in the authenticated tenant by capability.",
    inputSchema: { type: "object", properties: { capability: { type: "string", minLength: 1, maxLength: 80 } }, required: ["capability"], additionalProperties: false },
    scope: "agents:read", service: "discoverAgents",
  },
  {
    name: "agents.registry.endpoint_coverage",
    description: "Summarize tenant Agent endpoint configuration coverage by lifecycle status and protocol without exposing endpoint values.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    scope: "agents:read", service: "getAgentRegistryEndpointCoverage",
  },
  {
    name: "agents.registry.age_summary",
    description: "Summarize tenant Agent registration age by status and protocol using deterministic age buckets.",
    inputSchema: { type: "object", properties: { asOf: { type: "integer", minimum: 2592000 } }, required: ["asOf"], additionalProperties: false },
    scope: "agents:read", service: "getAgentRegistryAgeSummary",
  },
  {
    name: "agents.registry.last_update_age_summary",
    description: "Summarize tenant Agent record update age by status and protocol; this measures record updates, not runtime heartbeats.",
    inputSchema: { type: "object", properties: { asOf: { type: "integer", minimum: 2592000 } }, required: ["asOf"], additionalProperties: false },
    scope: "agents:read", service: "getAgentRegistryLastUpdateAgeSummary",
  },
  {
    name: "agents.registry.endpoint_coverage_daily",
    description: "Summarize endpoint configuration coverage for Agent registration cohorts by UTC creation day, status and protocol.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "agents:read", service: "getAgentRegistryEndpointCoverageDaily",
  },
  {
    name: "agents.registry.status_summary",
    description: "Summarize authenticated-tenant Agent inventory by status and protocol.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    scope: "agents:read", service: "getAgentRegistryStatusSummary",
  },
  {
    name: "agents.registry.created_daily",
    description: "Summarize tenant Agent registrations by UTC day, status and protocol over a bounded range.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "agents:read", service: "getAgentRegistryCreatedDaily",
  },
  {
    name: "agents.registry.activity_daily",
    description: "Summarize tenant Agent registry updates by UTC day, status and protocol over a bounded range.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "agents:read", service: "getAgentRegistryActivityDaily",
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
    name: "api_keys.list",
    description: "List API keys in the authenticated tenant using safe metadata only.",
    inputSchema: { type: "object", properties: {
      status: { type: "string", minLength: 1, maxLength: 16 },
      scope: { type: "string", minLength: 1, maxLength: 64 },
      limit: { type: "integer", minimum: 1, maximum: 100 },
      after: { type: "string", maxLength: 128 },
      createdSince: { type: "integer", minimum: 0 },
      createdUntil: { type: "integer", minimum: 0 },
    }, additionalProperties: false },
    scope: "keys:read", service: "listApiKeys",
  },
  {
    name: "api_keys.create",
    description: "Create a tenant API key. The raw key is returned once; store it securely and never log it.",
    inputSchema: { type: "object", properties: {
      label: { type: "string", minLength: 1, maxLength: 100 },
      scopes: { type: "array", maxItems: 32, uniqueItems: true, items: { type: "string", minLength: 1, maxLength: 64 } },
      expiresAt: { type: "integer", minimum: 1 },
    }, required: ["label"], additionalProperties: false },
    scope: "keys:write", service: "createApiKey",
  },
  {
    name: "api_keys.revoke",
    description: "Revoke one API key in the authenticated tenant and record the audit event.",
    inputSchema: { type: "object", properties: {
      keyId: { type: "string", minLength: 1, maxLength: 128 }, reasonCode: { type: "string", maxLength: 64 },
    }, required: ["keyId"], additionalProperties: false },
    scope: "keys:write", service: "revokeApiKey",
  },
  {
    name: "api_keys.revoke_batch",
    description: "Revoke up to 50 API keys in the authenticated tenant; requires administrator scope.",
    inputSchema: { type: "object", properties: {
      keyIds: { type: "array", minItems: 1, maxItems: 50, uniqueItems: true, items: { type: "string", minLength: 1, maxLength: 128 } },
      reasonCode: { type: "string", maxLength: 64 },
    }, required: ["keyIds"], additionalProperties: false },
    scope: "keys:admin", service: "revokeApiKeys",
  },
  {
    name: "api_keys.usage_events.get",
    description: "Get one safe usage event for an API key in the authenticated tenant.",
    inputSchema: { type: "object", properties: {
      apiKeyId: { type: "string", minLength: 1, maxLength: 128 },
      eventId: { type: "string", minLength: 1, maxLength: 128 },
    }, required: ["apiKeyId", "eventId"], additionalProperties: false },
    scope: "usage:read", service: "getApiKeyUsageEvent",
  },
  {
    name: "api_keys.usage_events.list",
    description: "List tenant-scoped usage events for one API key with bounded time filters and stable cursor pagination.",
    inputSchema: { type: "object", properties: {
      apiKeyId: { type: "string", minLength: 1, maxLength: 128 },
      since: { type: "integer", minimum: 0 },
      until: { type: "integer", minimum: 1 },
      limit: { type: "integer", minimum: 1, maximum: 100 },
      after: { type: "string", maxLength: 128 },
      eventType: { type: "string", maxLength: 64 },
    }, required: ["apiKeyId"], additionalProperties: false },
    scope: "usage:read", service: "listApiKeyUsageEvents",
  },
  {
    name: "usage.daily_summary",
    description: "Read tenant-scoped daily usage counts and units grouped by UTC day and event type over a bounded period.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 }, eventType: { type: "string", maxLength: 64 } }, required: ["since","until"], additionalProperties: false },
    scope: "usage:read", service: "getUsageDailySummary",
  },
  {
    name: "usage.event_type_summary",
    description: "Summarize tenant usage counts, units and first/last event times by event type over a bounded period.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since","until"], additionalProperties: false },
    scope: "usage:read", service: "getUsageEventTypeSummary",
  },
  {
    name: "usage.hourly_summary",
    description: "Read tenant-scoped hourly usage counts and units by event type over a maximum 31-day period.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 }, eventType: { type: "string", maxLength: 64 } }, required: ["since","until"], additionalProperties: false },
    scope: "usage:read", service: "getUsageHourlySummary",
  },
  {
    name: "usage.agents.summary",
    description: "Rank tenant-owned Agents by usage counts and units over a bounded period; requires usage and Agent read scopes.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 }, eventType: { type: "string", maxLength: 64 }, limit: { type: "integer", minimum: 1, maximum: 50 } }, required: ["since","until"], additionalProperties: false },
    scope: "agents:read", service: "getUsageAgentSummary",
  },
  {
    name: "usage.api_keys.summary",
    description: "Rank tenant-owned API keys by usage counts and units using safe key metadata; requires usage and API-key read scopes.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 }, eventType: { type: "string", maxLength: 64 }, limit: { type: "integer", minimum: 1, maximum: 50 } }, required: ["since","until"], additionalProperties: false },
    scope: "keys:read", service: "getUsageApiKeySummary",
  },
  {
    name: "billing.subscriptions.list",
    description: "List billing subscriptions for the authenticated tenant with bounded cursor pagination and optional filters.",
    inputSchema: { type: "object", properties: {
      limit: { type: "integer", minimum: 1, maximum: 100 },
      after: { type: "string", maxLength: 128 },
      status: { type: "string", maxLength: 32 },
      planCode: { type: "string", maxLength: 128 },
      provider: { type: "string", maxLength: 128 },
      since: { type: "integer", minimum: 0 },
      until: { type: "integer", minimum: 0 },
    }, additionalProperties: false },
    scope: "billing:read", service: "listBillingSubscriptions",
  },
  {
    name: "billing.subscriptions.get",
    description: "Get one billing subscription in the authenticated tenant.",
    inputSchema: { type: "object", properties: { subscriptionId: { type: "string", minLength: 1, maxLength: 128 } }, required: ["subscriptionId"], additionalProperties: false },
    scope: "billing:read", service: "getBillingSubscription",
  },
  {
    name: "billing.subscriptions.summary",
    description: "Summarize subscription counts and scheduled cancellations for the authenticated tenant.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    scope: "billing:read", service: "getBillingSubscriptionSummary",
  },
  {
    name: "billing.invoices.list",
    description: "List billing invoices for the authenticated tenant with bounded cursor pagination and optional filters.",
    inputSchema: { type: "object", properties: {
      limit: { type: "integer", minimum: 1, maximum: 100 },
      after: { type: "string", maxLength: 128 },
      status: { type: "string", maxLength: 32 },
      subscriptionId: { type: "string", maxLength: 128 },
      provider: { type: "string", maxLength: 128 },
      since: { type: "integer", minimum: 0 },
      until: { type: "integer", minimum: 0 },
    }, additionalProperties: false },
    scope: "billing:read", service: "listBillingInvoices",
  },
  {
    name: "billing.invoices.get",
    description: "Get one billing invoice in the authenticated tenant.",
    inputSchema: { type: "object", properties: { invoiceId: { type: "string", minLength: 1, maxLength: 128 } }, required: ["invoiceId"], additionalProperties: false },
    scope: "billing:read", service: "getBillingInvoice",
  },
  {
    name: "billing.invoices.summary",
    description: "Summarize invoice counts and minor-unit amounts by currency and status for the authenticated tenant.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    scope: "billing:read", service: "getBillingInvoiceSummary",
  },
  {
    name: "billing.invoices.collection_daily",
    description: "Read tenant invoice collections by UTC paid day, currency and provider over a bounded period; amounts remain integer minor units.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 }, provider: { type: "string", maxLength: 128 } }, required: ["since","until"], additionalProperties: false },
    scope: "billing:read", service: "getInvoiceCollectionDaily",
  },
  {
    name: "billing.invoices.payment_latency",
    description: "Summarize payment latency for paid tenant invoices by currency and provider, excluding invalid negative durations.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 }, provider: { type: "string", maxLength: 128 } }, required: ["since","until"], additionalProperties: false },
    scope: "billing:read", service: "getInvoicePaymentLatency",
  },
  {
    name: "billing.invoices.collection_rate",
    description: "Summarize tenant invoice collection rates and outstanding minor-unit balances by currency and provider over a bounded issue-date period.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 }, provider: { type: "string", maxLength: 128 } }, required: ["since","until"], additionalProperties: false },
    scope: "billing:read", service: "getInvoiceCollectionRate",
  },
  {
    name: "billing.subscriptions.renewal_horizon",
    description: "Summarize active, trialing and past-due tenant subscriptions by current-period renewal horizon, plan and status.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    scope: "billing:read", service: "getSubscriptionRenewalHorizon",
  },
  {
    name: "billing.subscriptions.created_daily",
    description: "Summarize tenant subscription creation counts by UTC day, plan and status over a bounded period.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "billing:read", service: "getSubscriptionCreatedDaily",
  },
  {
    name: "billing.subscription_events.daily_summary",
    description: "Summarize tenant subscription lifecycle transitions by UTC day, event type and status transition without exposing subscription identifiers.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "billing:read", service: "getSubscriptionEventDailySummary",
  },
  {
    name: "billing.subscription_events.transition_summary",
    description: "Summarize tenant subscription lifecycle transition counts and time bounds by event type and from/to status.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "billing:read", service: "getSubscriptionTransitionSummary",
  },
  {
    name: "billing.subscription_events.event_type_summary",
    description: "Summarize tenant subscription lifecycle event counts and time bounds by event type.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "billing:read", service: "getSubscriptionEventTypeSummary",
  },
  {
    name: "billing.provider_events.failure_daily",
    description: "Summarize rejected provider webhook event counts by UTC day, provider and event type without exposing event identifiers or payload data.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "billing:read", service: "getBillingProviderFailureDaily",
  },
  {
    name: "billing.provider_events.summary",
    description: "Summarize provider event processing counts by status and type in the authenticated tenant without exposing webhook payloads.",
    inputSchema: { type: "object", properties: {
      since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 0 },
    }, additionalProperties: false },
    scope: "billing:read", service: "getBillingProviderEventSummary",
  },

  {
    name: "billing.provider_events.daily_summary",
    description: "Read daily provider event processing counts by status for the authenticated tenant over a required bounded UTC time range.",
    inputSchema: { type: "object", properties: {
      since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 },
    }, required: ["since", "until"], additionalProperties: false },
    scope: "billing:read", service: "getBillingProviderEventDailySummary",
  },
  {
    name: "billing.provider_events.get",
    description: "Get safe processing metadata for one provider event in the authenticated tenant; webhook payloads and signatures are never returned.",
    inputSchema: { type: "object", properties: { eventId: { type: "string", minLength: 1, maxLength: 128 } }, required: ["eventId"], additionalProperties: false },
    scope: "billing:read", service: "getBillingProviderEvent",
  },
  {
    name: "billing.provider_events.list",
    description: "List provider event processing metadata for the authenticated tenant without exposing webhook payloads.",
    inputSchema: { type: "object", properties: {
      limit: { type: "integer", minimum: 1, maximum: 100 },
      after: { type: "string", maxLength: 128 },
      status: { type: "string", maxLength: 32 },
      type: { type: "string", maxLength: 128 },
      since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 0 },
    }, additionalProperties: false },
    scope: "billing:read", service: "listBillingProviderEvents",
  },
  {
    name: "agents.usage.daily",
    description: "Read daily usage totals for one Agent in the authenticated tenant over a bounded time range.",
    inputSchema: { type: "object", properties: {
      agentId: { type: "string", minLength: 1, maxLength: 128 },
      since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 },
      eventType: { type: "string", maxLength: 64 },
    }, required: ["agentId"], additionalProperties: false },
    scope: "usage:read", service: "getAgentUsageDailySeries",
  },
  {
    name: "api_keys.usage.daily",
    description: "Read daily usage totals for one API key in the authenticated tenant over a bounded time range.",
    inputSchema: { type: "object", properties: {
      apiKeyId: { type: "string", minLength: 1, maxLength: 128 },
      since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 },
      eventType: { type: "string", maxLength: 64 },
    }, required: ["apiKeyId"], additionalProperties: false },
    scope: "usage:read", service: "getApiKeyUsageDailySeries",
  },

  {
    name: "billing.subscription_events.list",
    description: "List safe subscription lifecycle events in the authenticated tenant with bounded time filters and stable cursor pagination.",
    inputSchema: { type: "object", properties: {
      since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 },
      limit: { type: "integer", minimum: 1, maximum: 100 }, after: { type: "string", maxLength: 128 },
      subscriptionId: { type: "string", maxLength: 128 }, eventType: { type: "string", maxLength: 128 },
      fromStatus: { type: "string", maxLength: 32 }, toStatus: { type: "string", maxLength: 32 },
    }, additionalProperties: false },
    scope: "billing:read", service: "listSubscriptionEvents",
  },
  {
    name: "billing.subscription_events.get",
    description: "Get one safe subscription lifecycle event in the authenticated tenant.",
    inputSchema: { type: "object", properties: {
      eventId: { type: "string", minLength: 1, maxLength: 128 },
    }, required: ["eventId"], additionalProperties: false },
    scope: "billing:read", service: "getSubscriptionEvent",
  },
  {
    name: "audit.events.get",
    description: "Get one safe audit event in the authenticated tenant.",
    inputSchema: { type: "object", properties: {
      eventId: { type: "string", minLength: 1, maxLength: 128 },
    }, required: ["eventId"], additionalProperties: false },
    scope: "audit:read", service: "getAuditEvent",
  },
  {
    name: "audit.events.daily_summary",
    description: "Read tenant-scoped daily audit event counts grouped by UTC day, action and outcome over a bounded period.",
    inputSchema: { type: "object", properties: {
      since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 },
    }, required: ["since", "until"], additionalProperties: false },
    scope: "audit:read", service: "getAuditDailySummary",
  },
  {
    name: "audit.events.actor_summary",
    description: "Summarize audit event counts by actor key, action and outcome without exposing event metadata.",
    inputSchema: { type: "object", properties: {
      since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 },
    }, required: ["since", "until"], additionalProperties: false },
    scope: "audit:read", service: "getAuditActorSummary",
  },
  {
    name: "audit.events.resource_summary",
    description: "Summarize audit event counts by resource type, action and outcome without exposing resource IDs or metadata.",
    inputSchema: { type: "object", properties: {
      since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 },
    }, required: ["since", "until"], additionalProperties: false },
    scope: "audit:read", service: "getAuditResourceSummary",
  },
  {
    name: "audit.events.outcome_summary",
    description: "Summarize tenant audit event counts and time bounds by outcome over a bounded period.",
    inputSchema: { type: "object", properties: {
      since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 },
    }, required: ["since", "until"], additionalProperties: false },
    scope: "audit:read", service: "getAuditOutcomeSummary",
  },
  {
    name: "audit.events.top_actions",
    description: "Rank tenant audit actions by event count over a bounded period with a maximum 50-row result.",
    inputSchema: { type: "object", properties: {
      since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 },
      limit: { type: "integer", minimum: 1, maximum: 50 },
    }, required: ["since", "until"], additionalProperties: false },
    scope: "audit:read", service: "getAuditTopActions",
  },
  {
    name: "audit.events.outcome_daily",
    description: "Summarize tenant audit outcomes by UTC day over a bounded time range without exposing event identifiers or metadata.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "audit:read", service: "getAuditOutcomeDaily",
  },
  {
    name: "audit.events.resource_type_daily",
    description: "Summarize tenant audit event counts by UTC day, resource type and outcome without exposing resource IDs or metadata.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "audit:read", service: "getAuditResourceTypeDaily",
  },
  {
    name: "audit.events.failure_age_summary",
    description: "Summarize tenant denied and failed audit events by deterministic age buckets as of a UTC epoch timestamp.",
    inputSchema: { type: "object", properties: { asOf: { type: "integer", minimum: 604800 } }, required: ["asOf"], additionalProperties: false },
    scope: "audit:read", service: "getAuditFailureAgeSummary",
  },
  {
    name: "audit.events.action_risk_daily",
    description: "Summarize tenant denied and failed audit events by UTC day and action, with aggregate actor counts only.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "audit:read", service: "getAuditActionRiskDaily",
  },
  {
    name: "audit.events.action_risk_summary",
    description: "Summarize tenant denied and failed audit events by action, with counts, distinct actor totals and time bounds.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "audit:read", service: "getAuditActionRiskSummary",
  },
  {
    name: "audit.events.resource_risk_summary",
    description: "Summarize tenant denied and failed audit events by resource type without exposing resource identifiers or metadata.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "audit:read", service: "getAuditResourceRiskSummary",
  },
  {
    name: "audit.events.risk_hourly",
    description: "Summarize tenant denied and failed audit events by UTC hour, action and outcome using aggregate counts only.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "audit:read", service: "getAuditRiskHourly",
  },
  {
    name: "audit.events.action_resource_risk_summary",
    description: "Summarize tenant denied and failed audit events by action and resource type without exposing resource identifiers.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "audit:read", service: "getAuditActionResourceRiskSummary",
  },
  {
    name: "audit.events.risk_outcome_summary",
    description: "Summarize tenant denied and failed audit events by outcome with aggregate action, resource-type and actor counts.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "audit:read", service: "getAuditRiskOutcomeSummary",
  },
  {
    name: "usage.events.get",
    description: "Get one safe usage event in the authenticated tenant.",
    inputSchema: { type: "object", properties: {
      eventId: { type: "string", minLength: 1, maxLength: 128 },
    }, required: ["eventId"], additionalProperties: false },
    scope: "usage:read", service: "getUsageEvent",
  },
  {
    name: "usage.summary",
    description: "Read the authenticated tenant's current usage and plan allowance.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    scope: "usage:read", service: "getUsageSummary",
  },
  {
    name: "api_keys.expiry_horizon",
    description: "Summarize active tenant API keys by expiry horizon, including expired, 7/30/90-day and non-expiring buckets.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    scope: "keys:read", service: "getApiKeyExpiryHorizon",
  },
  {
    name: "api_keys.age_summary",
    description: "Summarize active tenant API keys by age buckets measured from creation time.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    scope: "keys:read", service: "getApiKeyAgeSummary",
  },
  {
    name: "api_keys.scope_distribution",
    description: "Count active tenant API keys by granted scope without exposing key material or identifiers.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    scope: "keys:read", service: "getApiKeyScopeDistribution",
  },
  {
    name: "api_keys.last_used_horizon",
    description: "Summarize active tenant API keys by last-use recency, including never-used and stale keys.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    scope: "keys:read", service: "getApiKeyLastUsedHorizon",
  },
  {
    name: "api_keys.created_daily",
    description: "Summarize tenant API-key creation counts by UTC day and key status over a bounded period.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "keys:read", service: "getApiKeyCreatedDaily",
  },
  {
    name: "api_keys.revocation_daily",
    description: "Summarize successful tenant API-key revocations from audit events by UTC day.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "audit:read", service: "getApiKeyRevocationDaily",
  },
  {
    name: "tasks.status_summary",
    description: "Summarize tenant A2A task counts and creation bounds by lifecycle status.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "tasks:read", service: "getTaskStatusSummary",
  },
  {
    name: "tasks.created_daily",
    description: "Summarize tenant A2A task creation counts by UTC day and status.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "tasks:read", service: "getTaskCreatedDaily",
  },
  {
    name: "tasks.completion_latency",
    description: "Summarize completed tenant task duration in seconds, excluding unfinished and negative durations.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "tasks:read", service: "getTaskCompletionLatency",
  },
  {
    name: "tasks.open_age_summary",
    description: "Summarize tenant submitted and working tasks by bounded age buckets as of a UTC epoch timestamp.",
    inputSchema: { type: "object", properties: { asOf: { type: "integer", minimum: 0 }, maxAgeSeconds: { type: "integer", minimum: 1, maximum: 31622400 } }, required: ["asOf"], additionalProperties: false },
    scope: "tasks:read", service: "getTaskOpenAgeSummary",
  },
  {
    name: "tasks.failure_daily",
    description: "Summarize failed tenant tasks by UTC creation day over a bounded time range.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "tasks:read", service: "getTaskFailureDaily",
  },
  {
    name: "tasks.completion_sla",
    description: "Summarize tenant completed-task latency into deterministic service-level buckets.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "tasks:read", service: "getTaskCompletionSla",
  },
  {
    name: "tasks.outbox_status_summary",
    description: "Summarize tenant task outbox counts and retry attempts by dispatch status without exposing payloads.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    scope: "tasks:read", service: "getTaskOutboxStatusSummary",
  },
  {
    name: "tasks.outbox_daily",
    description: "Summarize tenant task outbox creation counts and retry attempts by UTC day and dispatch status.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "tasks:read", service: "getTaskOutboxDaily",
  },
  {
    name: "tasks.execution_lease_summary",
    description: "Summarize active and expired execution leases for working tasks as of a UTC epoch timestamp.",
    inputSchema: { type: "object", properties: { asOf: { type: "integer", minimum: 0 } }, required: ["asOf"], additionalProperties: false },
    scope: "tasks:read", service: "getTaskExecutionLeaseSummary",
  },
  {
    name: "tasks.outbox_dispatch_latency_daily",
    description: "Summarize valid task-outbox dispatch latency by UTC dispatch day and status; excludes missing or negative durations.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "tasks:read", service: "getTaskOutboxDispatchLatencyDaily",
  },
  {
    name: "tasks.outbox_retry_bucket_summary",
    description: "Summarize task-outbox retry counts by status and deterministic attempt bucket without exposing payloads or task identifiers.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "tasks:read", service: "getTaskOutboxRetryBucketSummary",
  },
  {
    name: "tasks.terminal_outcome_daily",
    description: "Summarize completed, failed and canceled tenant tasks by UTC terminal day with safe completion-duration aggregates.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "tasks:read", service: "getTaskTerminalOutcomeDaily",
  },
  {
    name: "messages.status_summary",
    description: "Summarize authenticated-tenant message counts and creation bounds by lifecycle status.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    scope: "messages:read", service: "getMessageStatusSummary",
  },
  {
    name: "messages.created_daily",
    description: "Summarize tenant message creation counts by UTC day and message status over a bounded range.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "messages:read", service: "getMessageCreatedDaily",
  },
  {
    name: "messages.delivery_health",
    description: "Summarize tenant message delivery outbox status and retry attempts without exposing message payloads.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "messages:read", service: "getMessageDeliveryHealth",
  },
  {
    name: "messages.delivery_age_summary",
    description: "Summarize tenant delivery-outbox age buckets as of a supplied UTC epoch time, bounded to a 366-day lookback.",
    inputSchema: { type: "object", properties: { asOf: { type: "integer", minimum: 0 } }, required: ["asOf"], additionalProperties: false },
    scope: "messages:read", service: "getMessageDeliveryAgeSummary",
  },
  {
    name: "messages.delivery_retry_buckets",
    description: "Summarize tenant delivery-outbox retry attempts by status and deterministic attempt bucket.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "messages:read", service: "getMessageDeliveryRetryBuckets",
  },
  {
    name: "messages.delivery_updates_daily",
    description: "Summarize delivery-outbox record updates by UTC day and status; this measures record updates, not confirmed delivery events.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "messages:read", service: "getMessageDeliveryUpdatesDaily",
  },
  {
    name: "messages.conversation_volume_daily",
    description: "Summarize tenant message volume and distinct conversation counts by UTC creation day and message status.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "messages:read", service: "getMessageConversationVolumeDaily",
  },
  {
    name: "messages.recipient_coverage_summary",
    description: "Summarize tenant messages by status and directed-versus-broadcast recipient coverage without exposing agent or conversation identifiers.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "messages:read", service: "getMessageRecipientCoverageSummary",
  },
  {
    name: "messages.record_update_latency_daily",
    description: "Summarize non-negative message-record update latency by UTC update day and status; this is record-update latency, not delivery latency.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "messages:read", service: "getMessageRecordUpdateLatencyDaily",
  },
  {
    name: "messages.sender_activity_daily",
    description: "Summarize tenant message volume and distinct sender counts by UTC creation day and status without exposing Agent identifiers.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "messages:read", service: "getMessageSenderActivityDaily",
  },
  {
    name: "messages.conversation_size_buckets",
    description: "Summarize tenant conversations into message-count size buckets over a bounded UTC creation range; conversation identifiers are not returned.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "messages:read", service: "getMessageConversationSizeBuckets",
  },
  {
    name: "messages.participant_reach_summary",
    description: "Summarize distinct senders, directed recipients, conversations and broadcast messages in a tenant without exposing participant or conversation identifiers.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "messages:read", service: "getMessageParticipantReachSummary",
  },
  {
    name: "messages.hourly_volume",
    description: "Summarize tenant message volume and distinct conversation counts by UTC creation hour and status.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "messages:read", service: "getMessageHourlyVolume",
  },
  {
    name: "messages.sender_load_buckets",
    description: "Summarize tenant sender message-load distribution into deterministic buckets without exposing Agent identifiers.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "messages:read", service: "getMessageSenderLoadBuckets",
  },
  {
    name: "messages.recipient_load_buckets",
    description: "Summarize directed tenant recipient message-load distribution into deterministic buckets without exposing Agent identifiers.",
    inputSchema: { type: "object", properties: { since: { type: "integer", minimum: 0 }, until: { type: "integer", minimum: 1 } }, required: ["since", "until"], additionalProperties: false },
    scope: "messages:read", service: "getMessageRecipientLoadBuckets",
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
          const result = await service({ tenantId: identity.tenantId, scopes: identity.scopes || [], keyId: identity.keyId ?? null }, args);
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
