const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const STATUS = new Set(["incomplete", "trialing", "active", "past_due", "canceled", "unpaid"]);
const DIGEST = /^[a-f0-9]{64}$/i;

function validate(event, now) {
  if (!event || typeof event !== "object" || Array.isArray(event) ||
      !ID.test(event.tenantId || "") || !ID.test(event.subscriptionId || "") ||
      !ID.test(event.provider || "") || !ID.test(event.eventId || "")) {
    throw new TypeError("billing event identity invalid");
  }
  if (!STATUS.has(event.status) || !Number.isSafeInteger(event.providerCreatedAt) ||
      event.providerCreatedAt < 1 || !Number.isSafeInteger(now) || now < 0) {
    throw new TypeError("billing event fields invalid");
  }
  if (event.type !== undefined && (typeof event.type !== "string" || !/^[a-z][a-z0-9._-]{1,95}$/i.test(event.type))) {
    throw new TypeError("event type is invalid");
  }
  if (event.payloadDigest !== undefined && event.payloadDigest !== "" &&
      (typeof event.payloadDigest !== "string" || !DIGEST.test(event.payloadDigest))) {
    throw new TypeError("payloadDigest must be a SHA-256 hex digest");
  }
  for (const field of ["currentPeriodStart", "currentPeriodEnd", "canceledAt"]) {
    if (event[field] !== undefined && event[field] !== null &&
        (!Number.isSafeInteger(event[field]) || event[field] < 0)) {
      throw new TypeError(`${field} must be a non-negative safe integer`);
    }
  }
  if (event.cancelAtPeriodEnd !== undefined && typeof event.cancelAtPeriodEnd !== "boolean") {
    throw new TypeError("cancelAtPeriodEnd must be a boolean");
  }
}

export async function applyOrderedBillingEvent(db, event, now = Math.floor(Date.now() / 1000)) {
  validate(event, now);
  const id = crypto.randomUUID();
  const payloadDigest = event.payloadDigest || "";
  const insert = db.prepare(
    "INSERT INTO billing_event_ordering(id,provider,provider_event_id,tenant_id,subscription_id,event_type,provider_created_at,received_at,payload_digest) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(provider,provider_event_id) DO NOTHING",
  ).bind(id, event.provider, event.eventId, event.tenantId, event.subscriptionId,
    event.type || "subscription.updated", event.providerCreatedAt, now, payloadDigest);
  const update = db.prepare(
    "UPDATE subscriptions SET status=?,current_period_start=COALESCE(?,current_period_start),current_period_end=COALESCE(?,current_period_end),cancel_at_period_end=COALESCE(?,cancel_at_period_end),canceled_at=COALESCE(?,canceled_at),updated_at=? WHERE tenant_id=? AND id=? AND provider=? AND EXISTS(SELECT 1 FROM billing_event_ordering e WHERE e.provider=? AND e.provider_event_id=? AND e.tenant_id=? AND e.subscription_id=? AND e.id=?) AND NOT EXISTS(SELECT 1 FROM billing_event_ordering newer WHERE newer.tenant_id=? AND newer.subscription_id=? AND newer.provider=? AND (newer.provider_created_at>? OR (newer.provider_created_at=? AND (newer.provider>? OR (newer.provider=? AND newer.provider_event_id>?)))))",
  ).bind(event.status, event.currentPeriodStart ?? null, event.currentPeriodEnd ?? null,
    event.cancelAtPeriodEnd === undefined ? null : (event.cancelAtPeriodEnd ? 1 : 0),
    event.canceledAt ?? null, now, event.tenantId, event.subscriptionId, event.provider,
    event.provider, event.eventId, event.tenantId, event.subscriptionId, id,
    event.tenantId, event.subscriptionId, event.provider, event.providerCreatedAt, event.providerCreatedAt,
    event.provider, event.provider, event.eventId);
  const results = await db.batch([insert, update]);
  const inserted = Number(results?.[0]?.meta?.changes || 0);
  const updated = Number(results?.[1]?.meta?.changes || 0);
  if (inserted !== 1) {
    const prior = await db.prepare(
      "SELECT tenant_id,subscription_id,payload_digest FROM billing_event_ordering WHERE provider=? AND provider_event_id=? LIMIT 1",
    ).bind(event.provider, event.eventId).first();
    if (!prior || prior.tenant_id !== event.tenantId ||
        prior.subscription_id !== event.subscriptionId || prior.payload_digest !== payloadDigest) {
      return { applied: false, duplicate: false, stale: false, conflict: true, reason: "provider_event_conflict" };
    }
    return { applied: false, duplicate: true, stale: false };
  }
  if (updated === 1) return { applied: true, duplicate: false, stale: false };
  const subscription = await db.prepare(
    "SELECT provider FROM subscriptions WHERE tenant_id=? AND id=? LIMIT 1",
  ).bind(event.tenantId, event.subscriptionId).first();
  if (!subscription) return { applied: false, duplicate: false, stale: false, reason: "subscription_not_found" };
  if (subscription.provider !== event.provider) {
    return { applied: false, duplicate: false, stale: false, conflict: true, reason: "subscription_provider_mismatch" };
  }
  return { applied: false, duplicate: false, stale: true, reason: "stale_provider_event" };
}

export async function reconcileBillingLedger(db, { tenantId, limit = 100 } = {}) {
  if (!ID.test(tenantId || "") || !Number.isInteger(limit) || limit < 1 || limit > 500) {
    throw new TypeError("reconciliation filters invalid");
  }
  const result = await db.prepare(
    "SELECT e.provider,e.provider_event_id,e.subscription_id,e.provider_created_at,e.received_at,s.status AS current_status,s.updated_at AS subscription_updated_at,CASE WHEN EXISTS(SELECT 1 FROM billing_event_ordering newer WHERE newer.tenant_id=e.tenant_id AND newer.subscription_id=e.subscription_id AND newer.provider=e.provider AND (newer.provider_created_at>e.provider_created_at OR (newer.provider_created_at=e.provider_created_at AND (newer.provider>e.provider OR (newer.provider=e.provider AND newer.provider_event_id>e.provider_event_id))))) THEN 1 ELSE 0 END AS likely_superseded FROM billing_event_ordering e LEFT JOIN subscriptions s ON s.tenant_id=e.tenant_id AND s.id=e.subscription_id WHERE e.tenant_id=? ORDER BY e.received_at DESC,e.id DESC LIMIT ?",
  ).bind(tenantId, limit).all();
  return (result.results || []).map(row => ({
    ...row,
    subscriptionMissing: row.current_status === null,
    likelySuperseded: Number(row.likely_superseded) === 1,
  }));
}
