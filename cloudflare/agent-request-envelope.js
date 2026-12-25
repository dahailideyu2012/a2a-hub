const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const METHOD = /^[a-z][a-z0-9._:-]{0,63}$/;
const MAX_BYTES = 32768;
function plain(value) { return !!value && typeof value === "object" && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null); }
function safeUrl(value) {
  if (typeof value !== "string" || value.length > 2048) throw new TypeError("targetUrl is invalid");
  let url;
  try { url = new URL(value); } catch { throw new TypeError("targetUrl is invalid"); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new TypeError("targetUrl must be credential-free HTTPS without fragment");
  return url;
}
function encodedSize(value) {
  let json;
  try { json = JSON.stringify(value); } catch { throw new TypeError("payload is not JSON serializable"); }
  if (typeof json !== "string") throw new TypeError("payload is not JSON serializable");
  return new TextEncoder().encode(json).byteLength;
}
function validateIdentity(value, name) { if (typeof value !== "string" || !ID.test(value)) throw new TypeError(name + " is invalid"); }
function cloneJson(value) { return JSON.parse(JSON.stringify(value)); }
function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
export function createAgentRequestEnvelope({ tenantId, agentId, requestId, method, targetUrl, issuedAt, expiresAt, payload } = {}) {
  validateIdentity(tenantId, "tenantId"); validateIdentity(agentId, "agentId"); validateIdentity(requestId, "requestId");
  if (typeof method !== "string" || !METHOD.test(method)) throw new TypeError("method is invalid");
  const target = safeUrl(targetUrl);
  if (!Number.isSafeInteger(issuedAt) || issuedAt < 0 || !Number.isSafeInteger(expiresAt) || expiresAt <= issuedAt || expiresAt - issuedAt > 300) throw new RangeError("request time window is invalid");
  if (!plain(payload)) throw new TypeError("payload must be a plain object");
  const copied = cloneJson(payload);
  const payloadBytes = encodedSize(copied);
  if (payloadBytes > MAX_BYTES) throw new RangeError("payload exceeds 32 KiB");
  return Object.freeze({ version: 1, tenantId, agentId, requestId, method, targetOrigin: target.origin, targetUrl: target.href, issuedAt, expiresAt, payload: deepFreeze(copied), payloadBytes });
}
export function validateAgentResponseEnvelope(request, response, { now, maxResponseBytes = MAX_BYTES } = {}) {
  if (!plain(request) || request.version !== 1 || !plain(response)) throw new TypeError("request or response envelope is invalid");
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError("now is invalid");
  if (request.tenantId !== response.tenantId || request.agentId !== response.agentId || request.requestId !== response.requestId || request.targetOrigin !== response.targetOrigin) return { valid: false, reason: "correlation_mismatch" };
  if (!Number.isSafeInteger(response.receivedAt) || response.receivedAt < request.issuedAt || response.receivedAt > now || response.receivedAt > request.expiresAt || now > request.expiresAt) return { valid: false, reason: "request_expired" };
  if (!Number.isInteger(response.status) || response.status < 100 || response.status > 599 || !plain(response.payload)) return { valid: false, reason: "response_shape_invalid" };
  const bytes = encodedSize(response.payload);
  if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1 || maxResponseBytes > MAX_BYTES || bytes > maxResponseBytes) return { valid: false, reason: "response_too_large" };
  return { valid: true, status: response.status, responseBytes: bytes };
}
