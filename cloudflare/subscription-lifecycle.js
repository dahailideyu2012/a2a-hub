const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CANCELLABLE = new Set(["trialing", "active", "past_due"]);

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

function validId(value, name) {
  if (typeof value !== "string" || !ID.test(value)) {
    throw new TypeError(name + " is invalid");
  }
  return value;
}

function domainError(code) {
  return Object.assign(new Error(code), { code });
}

/**
 * Schedule cancellation at the end of the current billing period.
 * The subscription update and immutable event append are one D1 batch.
 * No provider is contacted here; a verified provider adapter performs the
 * actual remote cancellation and feeds the resulting signed event separately.
 */
export async function scheduleSubscriptionCancellation(
  db,
  { tenantId, subscriptionId, idempotencyKey, now = Math.floor(Date.now() / 1000) },
) {
  validId(tenantId, "tenantId");
  validId(subscriptionId, "subscriptionId");
  validId(idempotencyKey, "idempotencyKey");
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("timestamp is invalid");

  const prior = await db.prepare(
    "SELECT subscription_id,event_type FROM subscription_events WHERE tenant_id=? AND idempotency_key=? LIMIT 1",
  ).bind(tenantId, idempotencyKey).first();

  if (prior) {
    if (prior.subscription_id !== subscriptionId || prior.event_type !== "subscription.cancellation_scheduled") {
      throw domainError("idempotency_conflict");
    }
    return { scheduled: true, replayed: true };
  }

  const current = await db.prepare(
    "SELECT id,status,cancel_at_period_end FROM subscriptions WHERE tenant_id=? AND id=? LIMIT 1",
  ).bind(tenantId, subscriptionId).first();

  if (!current) throw domainError("subscription_not_found");
  if (!CANCELLABLE.has(current.status) || Number(current.cancel_at_period_end) === 1) {
    throw domainError("subscription_not_cancellable");
  }

  const eventId = crypto.randomUUID();
  const results = await db.batch([
    db.prepare(
      "UPDATE subscriptions SET cancel_at_period_end=1,updated_at=? WHERE tenant_id=? AND id=? AND status IN ('trialing','active','past_due') AND cancel_at_period_end=0",
    ).bind(now, tenantId, subscriptionId),
    db.prepare(
      "INSERT INTO subscription_events(id,tenant_id,subscription_id,event_type,from_status,to_status,idempotency_key,occurred_at) SELECT ?,tenant_id,id,'subscription.cancellation_scheduled',status,status,?,? FROM subscriptions WHERE tenant_id=? AND id=? AND cancel_at_period_end=1 AND changes()=1",
    ).bind(eventId, idempotencyKey, now, tenantId, subscriptionId),
  ]);

  if (Number(results?.[0]?.meta?.changes || 0) !== 1 ||
      Number(results?.[1]?.meta?.changes || 0) !== 1) {
    throw domainError("subscription_transition_conflict");
  }

  return { scheduled: true, replayed: false, eventId };
}

export async function listSubscriptionEvents(db, tenantId, options = {}) {
  validId(tenantId, "tenantId");
  const limit = options.limit ?? 50;
  const now = Math.floor(Date.now() / 1000);
  const until = options.until ?? now + 1;
  const since = options.since ?? Math.max(0, until - 366 * 86400);
  const after = options.after ?? "";
  const subscriptionId = options.subscriptionId ?? "";
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError("limit must be 1-100");
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(until) || until <= since || until - since > 366 * 86400) {
    throw new RangeError("time range is invalid or exceeds 366 days");
  }
  if (after && !ID.test(after)) throw new TypeError("cursor is invalid");
  if (subscriptionId) validId(subscriptionId, "subscriptionId");

  let cursor = null;
  if (after) {
    cursor = await db.prepare(
      "SELECT id,subscription_id,occurred_at FROM subscription_events WHERE tenant_id=? AND id=? AND occurred_at>=? AND occurred_at<? AND (?='' OR subscription_id=?) LIMIT 1",
    ).bind(tenantId, after, since, until, subscriptionId, subscriptionId).first();
    if (!cursor) throw new TypeError("cursor is invalid for the current subscription filters");
  }

  const filters = "tenant_id=? AND occurred_at>=? AND occurred_at<? AND (?='' OR subscription_id=?)";
  const args = [tenantId, since, until, subscriptionId, subscriptionId];
  const query = cursor
    ? db.prepare(
      "SELECT id,subscription_id,event_type,from_status,to_status,occurred_at FROM subscription_events WHERE " + filters +
      " AND (occurred_at<? OR (occurred_at=? AND id<?)) ORDER BY occurred_at DESC,id DESC LIMIT ?",
    ).bind(...args, cursor.occurred_at, cursor.occurred_at, cursor.id, limit + 1)
    : db.prepare(
      "SELECT id,subscription_id,event_type,from_status,to_status,occurred_at FROM subscription_events WHERE " + filters +
      " ORDER BY occurred_at DESC,id DESC LIMIT ?",
    ).bind(...args, limit + 1);
  const result = await query.all();
  const rows = result.results || [];
  const items = rows.slice(0, limit).map((row) => ({
    id: row.id,
    subscriptionId: row.subscription_id,
    eventType: row.event_type,
    fromStatus: row.from_status,
    toStatus: row.to_status,
    occurredAt: Number(row.occurred_at),
  }));
  return { items, nextCursor: rows.length > limit ? items.at(-1).id : null };
}


function csvCell(value) {
  let text = String(value ?? "");
  if (/^[\\t\\r\\n]/.test(text) || /^[\\s]*[=+\\-@]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

export async function exportSubscriptionEventsCsv(db, tenantId, {
  limit = 5000, subscriptionId = "", provider = "", eventType = "", since, until,
} = {}) {
  validId(tenantId, "tenantId");
  if (!Number.isInteger(limit) || limit < 1 || limit > 5000) throw new RangeError("limit must be 1-5000");
  if (subscriptionId) validId(subscriptionId, "subscriptionId");
  if (provider) validId(provider, "provider");
  if (eventType) validId(eventType, "eventType");
  if (since !== undefined && (!Number.isSafeInteger(since) || since < 0)) throw new TypeError("since must be a non-negative integer");
  if (until !== undefined && (!Number.isSafeInteger(until) || until < 0)) throw new TypeError("until must be a non-negative integer");
  if (since !== undefined && until !== undefined &&
      (until <= since || until - since > 366 * 86400)) throw new RangeError("event time range is invalid; maximum range is 366 days");

  const clauses = ["e.tenant_id=?"];
  const args = [tenantId];
  if (subscriptionId) { clauses.push("e.subscription_id=?"); args.push(subscriptionId); }
  if (provider) {
    clauses.push("EXISTS (SELECT 1 FROM subscriptions s WHERE s.tenant_id=e.tenant_id AND s.id=e.subscription_id AND s.provider=?)");
    args.push(provider);
  }
  if (eventType) { clauses.push("e.event_type=?"); args.push(eventType); }
  if (since !== undefined) { clauses.push("e.occurred_at>=?"); args.push(since); }
  if (until !== undefined) { clauses.push("e.occurred_at<?"); args.push(until); }
  args.push(limit);
  const result = await db.prepare(
    "SELECT e.id,e.subscription_id,e.event_type,e.from_status,e.to_status,e.occurred_at FROM subscription_events e WHERE " +
    clauses.join(" AND ") + " ORDER BY e.occurred_at DESC,e.id DESC LIMIT ?",
  ).bind(...args).all();
  const columns = ["id", "subscription_id", "event_type", "from_status", "to_status", "occurred_at"];
  const rows = [columns.join(","), ...(result.results || []).map((row) =>
    [row.id, row.subscription_id, row.event_type, row.from_status, row.to_status, row.occurred_at].map(csvCell).join(",")
  )];
  return new Response(rows.join("\\r\\n") + "\\r\\n", {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="subscription-events.csv"',
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export async function handleSubscriptionEventHistoryRequest(request, db, identity) {
  if (!identity?.tenantId) return json({ error: "unauthorized" }, 401);
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  if (!(identity.scopes || []).some((scope) => scope === "*" || scope === "billing:read")) {
    return json({ error: "insufficient_scope" }, 403);
  }
  const url = new URL(request.url);
  if (url.pathname.replace(/\\/$/, "") === "/v1/billing/subscription-events/export.csv") {
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
    const allowed = new Set(["limit", "subscriptionId", "provider", "eventType", "since", "until"]);
    const keys = [...url.searchParams.keys()];
    if (keys.some((key) => !allowed.has(key)) ||
        [...allowed].some((key) => url.searchParams.getAll(key).length > 1) ||
        [...url.searchParams.entries()].some(([, value]) => value === "")) {
      return json({ error: "invalid_subscription_event_parameter" }, 400);
    }
    const integer = (key) => {
      const raw = url.searchParams.get(key);
      if (raw === null) return undefined;
      if (!/^\\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new TypeError(key + " must be a safe integer");
      return Number(raw);
    };
    try {
      return await exportSubscriptionEventsCsv(db, identity.tenantId, {
        limit: integer("limit") ?? 5000,
        subscriptionId: url.searchParams.get("subscriptionId") || "",
        provider: url.searchParams.get("provider") || "",
        eventType: url.searchParams.get("eventType") || "",
        since: integer("since"), until: integer("until"),
      });
    } catch (error) {
      if (error instanceof TypeError || error instanceof RangeError) return json({ error: "invalid_request", detail: error.message }, 400);
      return json({ error: "subscription_events_unavailable" }, 503);
    }
  }
  const allowed = new Set(["since", "until", "limit", "after", "subscriptionId"]);
  const keys = [...url.searchParams.keys()];
  if (keys.some((key) => !allowed.has(key)) ||
      [...allowed].some((key) => url.searchParams.getAll(key).length > 1) ||
      [...url.searchParams.entries()].some(([, value]) => value === "")) {
    return json({ error: "invalid_subscription_event_parameter" }, 400);
  }
  const integer = (key) => {
    const raw = url.searchParams.get(key);
    if (raw === null) return undefined;
    if (!/^\d+$/.test(raw)) throw new TypeError(key + " must be an integer");
    const value = Number(raw);
    if (!Number.isSafeInteger(value)) throw new TypeError(key + " must be a safe integer");
    return value;
  };
  try {
    return json(await listSubscriptionEvents(db, identity.tenantId, {
      since: integer("since"),
      until: integer("until"),
      limit: integer("limit"),
      after: url.searchParams.get("after") || "",
      subscriptionId: url.searchParams.get("subscriptionId") || "",
    }));
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) {
      return json({ error: "invalid_request", detail: error.message }, 400);
    }
    return json({ error: "subscription_events_unavailable" }, 503);
  }
}

export async function handleSubscriptionLifecycleRequest(request, db, identity) {
  if (!identity?.tenantId) return json({ error: "unauthorized" }, 401);

  const path = new URL(request.url).pathname.replace(/\/$/, "");
  const match = /^\/v1\/billing\/subscriptions\/([^/]+)\/cancel$/.exec(path);
  if (!match) return json({ error: "not_found" }, 404);
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const scopes = identity.scopes || [];
  if (!scopes.includes("*") && !scopes.includes("billing:write")) {
    return json({ error: "insufficient_scope" }, 403);
  }

  let subscriptionId;
  try {
    subscriptionId = decodeURIComponent(match[1]);
    validId(subscriptionId, "subscriptionId");
  } catch {
    return json({ error: "invalid_subscription_id" }, 400);
  }

  try {
    const contentType = request.headers.get("content-type") || "";
    if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
      return json({ error: "content_type_must_be_json" }, 415);
    }
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 4096) {
      return json({ error: "request_too_large" }, 413);
    }
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return json({ error: "invalid_json" }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some((key) => key !== "idempotencyKey")) {
      return json({ error: "invalid_request" }, 400);
    }

    const result = await scheduleSubscriptionCancellation(db, {
      tenantId: identity.tenantId,
      subscriptionId,
      idempotencyKey: body.idempotencyKey,
    });
    return json(result, result.replayed ? 200 : 202);
  } catch (error) {
    if (error instanceof TypeError) return json({ error: "invalid_request", detail: error.message }, 400);
    if (error.code === "subscription_not_found") return json({ error: "subscription_not_found" }, 404);
    if (error.code === "subscription_not_cancellable") return json({ error: "subscription_not_cancellable" }, 409);
    if (error.code === "idempotency_conflict") return json({ error: "idempotency_conflict" }, 409);
    if (error.code === "subscription_transition_conflict") return json({ error: "subscription_transition_conflict" }, 409);
    return json({ error: "subscription_unavailable" }, 503);
  }
}
