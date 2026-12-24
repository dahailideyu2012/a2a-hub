function ipv4Number(value) {
  if (typeof value !== "string") return null;
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    result = result * 256 + n;
  }
  return result;
}
function inRange(value, base, bits) {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return ((value >>> 0) & mask) === ((base >>> 0) & mask);
}
const DENY = [
  [0x00000000,8],[0x0a000000,8],[0x64400000,10],[0x7f000000,8],
  [0xa9fe0000,16],[0xac100000,12],[0xc0000000,24],[0xc0000200,24],
  [0xc0586300,24],[0xc0a80000,16],[0xc6120000,15],[0xc6336400,24],
  [0xcb007100,24],[0xe0000000,4],[0xf0000000,4]
];
function validHostname(hostname) {
  return typeof hostname === "string" && hostname.length <= 253 &&
    hostname === hostname.toLowerCase() && !hostname.endsWith(".") &&
    hostname.split(".").length >= 2 &&
    hostname.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}
export function createOutboundDnsPinSet(hostname, addresses, { resolvedAt, ttlSeconds = 60 } = {}) {
  if (!validHostname(hostname)) throw new TypeError("hostname is invalid");
  if (!Number.isSafeInteger(resolvedAt) || resolvedAt < 0) throw new RangeError("resolvedAt is invalid");
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 300) throw new RangeError("ttlSeconds is invalid");
  if (!Array.isArray(addresses) || addresses.length < 1 || addresses.length > 16) throw new RangeError("DNS address count is invalid");
  const seen = new Set();
  const normalized = [];
  for (const address of addresses) {
    const value = ipv4Number(address);
    if (value === null) throw new TypeError("DNS answer must be canonical IPv4");
    if (seen.has(address)) throw new TypeError("duplicate DNS answer");
    seen.add(address);
    if (DENY.some(([base, bits]) => inRange(value, base, bits))) throw new TypeError("DNS answer is not public");
    normalized.push(address);
  }
  normalized.sort((a, b) => ipv4Number(a) - ipv4Number(b));
  return { hostname, addresses: normalized, resolvedAt, expiresAt: resolvedAt + ttlSeconds };
}
export function isOutboundAddressPinned(pin, hostname, address, now) {
  if (!pin || typeof pin !== "object" || !Array.isArray(pin.addresses)) throw new TypeError("pin is invalid");
  if (!Number.isSafeInteger(now) || now < 0) throw new RangeError("now is invalid");
  return pin.hostname === hostname && now >= pin.resolvedAt && now < pin.expiresAt &&
    pin.addresses.includes(address);
}
