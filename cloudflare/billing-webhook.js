const MAX_BODY_BYTES = 64 * 1024;
const SIGNATURE_TOLERANCE_SECONDS = 300;
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  },
});

function hexToBytes(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/i.test(value)) return null;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function validId(value) {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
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
  const signed = new TextEncoder().encode(timestamp + "." + rawBody);
  return crypto.subtle.verify("HMAC", key, signature, signed);
}

export async function handleBillingWebhook(request, db, secret, providerName = "generic", now = Math.floor(Date.now() / 1000)) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!db || typeof db.prepare !== "function") return json({ error: "database_unavailable" }, 503);
  if (typeof secret !== "string" || secret.length < 32) return json({ error: "billing_webhook_not_configured" }, 503);
  if (typeof providerName !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(providerName)) {
    return json({ error: "billing_provider_invalid" }, 503);
  }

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
  if (!event || typeof event !== "object" || Array.isArray(event)
    || !validId(event.id) || typeof event.type !== "string" || event.type.length < 1 || event.type.length > 128
    || !Number.isSafeInteger(event.created) || event.created < 1 || !validId(event.tenantId)) {
    return json({ error: "invalid_event" }, 400);
  }

  try {
    const payloadDigest = await digestHex(rawBody);
    const insert = await db.prepare(
      "INSERT INTO billing_events (id,provider,provider_event_id,tenant_id,event_type,payload_digest,processed_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(provider,provider_event_id) DO NOTHING",
    ).bind(crypto.randomUUID(), providerName, event.id, event.tenantId, event.type, payloadDigest, now).run();

    if (Number(insert?.meta?.changes || 0) === 1) {
      return json({ accepted: true, duplicate: false, eventId: event.id }, 202);
    }

    const existing = await db.prepare(
      "SELECT tenant_id,payload_digest FROM billing_events WHERE provider=? AND provider_event_id=? LIMIT 1",
    ).bind(providerName, event.id).first();
    if (!existing) return json({ error: "billing_event_persistence_uncertain" }, 503);
    if (existing.tenant_id !== event.tenantId || existing.payload_digest !== payloadDigest) {
      return json({ error: "billing_event_idempotency_conflict" }, 409);
    }
    return json({ accepted: true, duplicate: true, eventId: event.id }, 200);
  } catch {
    return json({ error: "billing_event_persistence_failed" }, 503);
  }
}
