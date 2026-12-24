const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
function validHost(host) {
  return typeof host === "string" && host.length <= 253 && host === host.toLowerCase() &&
    !host.endsWith(".") && host.split(".").length >= 2 &&
    host.split(".").every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part));
}
function ipv4(value) {
  if (typeof value !== "string") return null;
  const parts = value.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^(0|[1-9][0-9]{0,2})$/.test(part) || Number(part) > 255)) return null;
  return parts.reduce((n, part) => n * 256 + Number(part), 0);
}
function publicIpv4(value) {
  const n = ipv4(value);
  if (n === null) return false;
  // Conservative denylist of IANA special-purpose, private, documentation,
  // benchmarking, multicast, and reserved IPv4 ranges.
  const ranges = [
    [0x00000000,8],[0x0a000000,8],[0x64400000,10],[0x7f000000,8],
    [0xa9fe0000,16],[0xac100000,12],[0xc0000000,24],[0xc0000200,24],
    [0xc0586300,24],[0xc0a80000,16],[0xc6120000,15],[0xc6336400,24],
    [0xcb007100,24],[0xe0000000,4],[0xf0000000,4],
  ];
  return !ranges.some(([base,bits]) => {
    const mask = (0xffffffff << (32-bits)) >>> 0;
    return ((n >>> 0) & mask) === ((base >>> 0) & mask);
  });
}
function safeUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new TypeError("outbound URL is invalid"); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash || (url.port && url.port !== "443") || !validHost(url.hostname)) {
    throw new TypeError("outbound URL is not permitted");
  }
  return url;
}
function validatePinAnswers(host, answers) {
  if (!Array.isArray(answers) || answers.length < 1 || answers.length > 16) throw new TypeError("DNS answer set is invalid");
  const unique = new Set(answers);
  if (unique.size !== answers.length || answers.some((address) => !publicIpv4(address))) throw new TypeError("DNS answer set contains a non-public or invalid address");
  return [...unique].sort((a,b) => ipv4(a)-ipv4(b));
}

/**
 * Fetches only through an injected transport that guarantees connection to the
 * exact supplied IPv4 address while preserving TLS SNI/hostname verification.
 * There is deliberately no global-fetch fallback.
 */
export async function fetchOutboundAgent(urlValue, {
  tenantId, allowedHosts, resolveDns, fetchPinned, now = Math.floor(Date.now()/1000), maxRedirects = 3,
} = {}) {
  if (typeof tenantId !== "string" || !ID.test(tenantId)) throw new TypeError("tenantId is invalid");
  if (!Array.isArray(allowedHosts) || allowedHosts.length > 500 || allowedHosts.some((host) => !validHost(host))) throw new TypeError("tenant egress allowlist is invalid");
  if (typeof resolveDns !== "function" || typeof fetchPinned !== "function") throw new TypeError("pinned outbound transport is unavailable");
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError("now is invalid");
  if (!Number.isInteger(maxRedirects) || maxRedirects < 0 || maxRedirects > 5) throw new RangeError("maxRedirects is invalid");
  let current = safeUrl(urlValue);
  if (!allowedHosts.includes(current.hostname)) throw new TypeError("hostname is not allowed for tenant");
  const visited = new Set();
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (visited.has(current.href)) throw new TypeError("outbound redirect loop detected");
    visited.add(current.href);
    const answers = validatePinAnswers(current.hostname, await resolveDns(current.hostname));
    const response = await fetchPinned(current.href, {
      address: answers[0], serverName: current.hostname, redirect: "manual", tenantId,
    });
    if (!response || !Number.isInteger(response.status)) throw new TypeError("pinned transport returned an invalid response");
    if (!REDIRECTS.has(response.status)) return response;
    if (hop === maxRedirects) throw new RangeError("outbound redirect limit exceeded");
    const location = response.headers?.get?.("location");
    if (!location) throw new TypeError("redirect location is missing");
    const next = safeUrl(new URL(location, current).href);
    if (next.origin !== current.origin || !allowedHosts.includes(next.hostname)) throw new TypeError("cross-origin redirect is not allowed");
    current = next;
  }
  throw new RangeError("outbound redirect limit exceeded");
}
