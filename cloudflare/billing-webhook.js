import { applyVerifiedSubscriptionEvent, prepareInvoiceSnapshot } from "./subscription-billing.js";

const MAX_BODY_BYTES = 64 * 1024;
const SIGNATURE_TOLERANCE_SECONDS = 300;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SUBSCRIPTION_EVENTS = new Set(["subscription.created", "subscription.updated", "subscription.deleted"]);
const INVOICE_EVENTS = new Set(["invoice.created", "invoice.updated", "invoice.paid", "invoice.voided"]);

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

function validId(value) {
  return typeof value === "string" && ID.test(value);
}

function hexToBytes(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/i.test(value)) return null;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function onlyKeys(value, allowed) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).every((key) => allowed.has(key));
}

async function digestHex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function verifySignature(secret, timestamp, rawBody, signature) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  return crypto.subtle.verify(
    "HMAC",
    key,
    signature,
    new TextEncoder().encode(timestamp + "." + rawBody),
  );
}

async function applyVerifiedInvoiceEvent(db,event,provider,payloadDigest,now){
  const readPrior=()=>db.prepare("SELECT tenant_id,payload_digest,status FROM billing_provider_events WHERE provider=? AND provider_event_id=? LIMIT 1").bind(provider,event.id).first();
  const resolvePrior=(prior)=>{
    if(!prior||prior.tenant_id!==event.tenantId||prior.payload_digest!==payloadDigest){
      const error=new Error("provider event id conflicts with different content");error.code="event_conflict";throw error;
    }
    if(prior.status==="applied")return {applied:true,replayed:true};
    if(prior.status==="rejected")return {applied:false,replayed:true,reason:"previously_rejected"};
    const error=new Error("provider event is already processing");error.code="event_processing";throw error;
  };
  const prior=await readPrior();
  if(prior)return resolvePrior(prior);

  const invoice=prepareInvoiceSnapshot(db,{...event.data,tenantId:event.tenantId,provider,providerEventCreatedAt:event.created},now,true);
  const insert=db.prepare("INSERT INTO billing_provider_events(id,provider,provider_event_id,tenant_id,event_type,payload_digest,status,received_at) SELECT ?,?,?,?,?,?,'pending',? FROM tenants WHERE id=? AND status='active' ON CONFLICT(provider,provider_event_id) DO NOTHING")
    .bind(crypto.randomUUID(),provider,event.id,event.tenantId,event.type,payloadDigest,now,event.tenantId);
  const markApplied=db.prepare("UPDATE billing_provider_events SET status='applied',processed_at=? WHERE provider=? AND provider_event_id=? AND tenant_id=? AND payload_digest=? AND status='pending' AND changes()=1")
    .bind(now,provider,event.id,event.tenantId,payloadDigest);
  let results;
  try{
    results=await db.batch([insert,invoice.statement,markApplied]);
  }catch(error){
    const raced=await readPrior();
    if(raced)return resolvePrior(raced);
    throw error;
  }
  const inserted=Number(results?.[0]?.meta?.changes||0);
  const invoiceChanges=Number(results?.[1]?.meta?.changes||0);
  const marked=Number(results?.[2]?.meta?.changes||0);
  if(inserted===0){
    const raced=await readPrior();
    if(raced)return resolvePrior(raced);
    const error=new Error("tenant is inactive or provider event was not persisted");error.code="tenant_inactive";throw error;
  }
  if(invoiceChanges!==1){
    const priorInvoice=await db.prepare("SELECT tenant_id,provider_event_created_at FROM billing_invoices WHERE provider=? AND provider_invoice_id=? LIMIT 1")
      .bind(provider,event.data.providerInvoiceId).first();
    const stale = priorInvoice && priorInvoice.tenant_id === event.tenantId &&
      Number(priorInvoice.provider_event_created_at || 0) > invoice.providerEventCreatedAt;
    await db.prepare("UPDATE billing_provider_events SET status='rejected',rejection_code=?,processed_at=? WHERE provider=? AND provider_event_id=? AND tenant_id=? AND status='pending'")
      .bind(stale ? "stale_invoice_event" : "invoice_snapshot_rejected",now,provider,event.id,event.tenantId).run();
    if(priorInvoice&&priorInvoice.tenant_id!==event.tenantId){
      const error=new Error("provider invoice id is already bound to another tenant");error.code="invoice_conflict";throw error;
    }
    return {applied:false,replayed:false,reason:stale?"stale_invoice_event":"invoice_snapshot_rejected"};
  }
  if(marked!==1)throw new Error("invoice webhook batch did not complete event status transition");
  return {applied:true,replayed:false};
}

export async function handleBillingWebhook(
  request,
  db,
  secret,
  providerName = "generic",
  now = Math.floor(Date.now() / 1000),
) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!db || typeof db.prepare !== "function") return json({ error: "database_unavailable" }, 503);
  if (typeof secret !== "string" || secret.length < 32) return json({ error: "billing_webhook_not_configured" }, 503);
  if (typeof providerName !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(providerName)) {
    return json({ error: "billing_provider_invalid" }, 503);
  }

  const contentType = request.headers.get("content-type") || "";
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) return json({ error: "content_type_must_be_json" }, 415);
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > MAX_BODY_BYTES)) {
    return json({ error: "request_too_large" }, 413);
  }

  let rawBody;
  try {
    rawBody = await request.text();
  } catch {
    return json({ error: "invalid_request_body" }, 400);
  }
  if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) return json({ error: "request_too_large" }, 413);

  const signatureHeader = request.headers.get("x-a2a-signature") || "";
  const match = /^t=(\d{1,12}),v1=([a-f0-9]{64})$/i.exec(signatureHeader);
  if (!match) return json({ error: "invalid_signature" }, 401);
  const timestamp = Number(match[1]);
  if (!Number.isSafeInteger(timestamp) || Math.abs(now - timestamp) > SIGNATURE_TOLERANCE_SECONDS) {
    return json({ error: "signature_timestamp_out_of_range" }, 401);
  }
  const signature = hexToBytes(match[2]);
  if (!signature || !(await verifySignature(secret, match[1], rawBody, signature))) {
    return json({ error: "invalid_signature" }, 401);
  }

  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return json({ error: "invalid_event" }, 400);
  }
  if (!onlyKeys(event, new Set(["id", "type", "created", "tenantId", "data"])) ||
      !validId(event.id) || typeof event.type !== "string" ||
      !Number.isSafeInteger(event.created) || event.created < 1 || !validId(event.tenantId) ||
      !event.data || typeof event.data !== "object" || Array.isArray(event.data)) {
    return json({ error: "invalid_event" }, 400);
  }

  try {
    const payloadDigest = await digestHex(rawBody);
    if (SUBSCRIPTION_EVENTS.has(event.type)) {
      if (!Number.isSafeInteger(event.created) || event.created < 0) return json({ error: "invalid_provider_event_timestamp" }, 400);
      if (!onlyKeys(event.data, new Set([
        "providerSubscriptionId", "planCode", "status", "currentPeriodStart",
        "currentPeriodEnd", "cancelAtPeriodEnd", "canceledAt",
      ]))) return json({ error: "invalid_subscription_event" }, 400);
      const result = await applyVerifiedSubscriptionEvent(db, {
        ...event.data,
        verified: true,
        provider: providerName,
        providerEventId: event.id,
        tenantId: event.tenantId,
        type: event.type,
        payloadDigest,
      }, now);
      if (!result.applied) return json({ error: result.reason || "subscription_event_rejected" }, 409);
      return json({ accepted: true, duplicate: Boolean(result.replayed), eventId: event.id }, result.replayed ? 200 : 202);
    }

    if (INVOICE_EVENTS.has(event.type)) {
      if (!Number.isSafeInteger(event.created) || event.created < 0) return json({ error: "invalid_provider_event_timestamp" }, 400);
      if (!onlyKeys(event.data, new Set([
        "providerInvoiceId", "providerSubscriptionId", "invoiceNumber", "status", "currency",
        "amountDue", "amountPaid", "periodStart", "periodEnd", "issuedAt", "paidAt",
      ]))) return json({ error: "invalid_invoice_event" }, 400);
      const result = await applyVerifiedInvoiceEvent(db, event, providerName, payloadDigest, now);
      if (!result.applied) return json({ error: result.reason || "invoice_event_rejected" }, 409);
      return json({ accepted: true, duplicate: Boolean(result.replayed), eventId: event.id }, result.replayed ? 200 : 202);
    }

    return json({ error: "unsupported_billing_event_type" }, 400);
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return json({ error: "invalid_billing_event", detail: error.message }, 400);
    if (error.code === "event_conflict" || error.code === "invoice_conflict" ||
        error.code === "event_processing" || error.code === "subscription_changed_concurrently") {
      return json({ error: error.code }, 409);
    }
    if (error.code === "tenant_inactive") return json({ error: "tenant_not_active" }, 404);
    return json({ error: "billing_event_application_failed" }, 503);
  }
}
