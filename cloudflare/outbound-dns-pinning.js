const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))*$/;
function integer(value, name, min = 0, max = Number.MAX_SAFE_INTEGER) { if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(name + " is invalid"); }
function ipv4(value) {
  if (typeof value !== "string") throw new TypeError("DNS address must be canonical public IPv4");
  const parts=value.split(".");
  if (parts.length!==4 || parts.some(p=>!/^0$|^[1-9][0-9]{0,2}$/.test(p) || Number(p)>255)) throw new TypeError("DNS address must be canonical IPv4");
  return parts.map(Number);
}
function inRange(n, base, bits) { return Math.floor(n / (2 ** (32-bits))) === Math.floor(base / (2 ** (32-bits))); }
function publicIPv4(value) {
  const p=ipv4(value), n=p[0]*16777216+p[1]*65536+p[2]*256+p[3];
  const blocked=[[0,8],[10*16777216,8],[100*16777216+64*65536,10],[127*16777216,8],[169*16777216+254*65536,16],[172*16777216+16*65536,12],[192*16777216,24],[192*16777216+2*65536,24],[192*16777216+88*65536+99*256,24],[192*16777216+168*65536,16],[198*16777216+18*65536,15],[198*16777216+51*65536,24],[203*16777216+0*65536+113*256,24],[224*16777216,3],[240*16777216,4]];
  return !blocked.some(([base,bits])=>inRange(n,base,bits));
}
function host(value) {
  if (typeof value!=="string") throw new TypeError("hostname is invalid");
  const normalized=value.trim().toLowerCase().replace(/\.$/,"");
  if (!HOST.test(normalized) || normalized.includes("..")) throw new TypeError("hostname is invalid");
  return normalized;
}
function normalizeAddresses(value) {
  if (!Array.isArray(value) || value.length<1 || value.length>16) throw new TypeError("addresses are invalid");
  const out=value.map(item=>{
    if (!publicIPv4(item)) throw new TypeError("DNS address is not public IPv4");
    return item;
  });
  if (new Set(out).size!==out.length) throw new TypeError("duplicate DNS address");
  return out.sort();
}
export function createOutboundDnsPinSet({ hostname, addresses, resolvedAt, expiresAt, maxTtlSeconds=60 } = {}) {
  const name=host(hostname); integer(resolvedAt,"resolvedAt"); integer(expiresAt,"expiresAt");
  integer(maxTtlSeconds,"maxTtlSeconds",1,300);
  if (expiresAt<=resolvedAt || expiresAt-resolvedAt>maxTtlSeconds) throw new RangeError("DNS pin lifetime is invalid");
  const pinned=normalizeAddresses(addresses);
  return Object.freeze({ hostname:name, addresses:Object.freeze(pinned), resolvedAt, expiresAt, addressFamily:4 });
}
export function verifyOutboundDnsPinSet({ pinSet, hostname, currentAddresses, now } = {}) {
  if (!pinSet || typeof pinSet!=="object" || !Array.isArray(pinSet.addresses)) throw new TypeError("pinSet is invalid");
  integer(now,"now");
  if (host(hostname)!==pinSet.hostname) return { valid:false, reason:"hostname_mismatch" };
  if (now<pinSet.resolvedAt || now>pinSet.expiresAt) return { valid:false, reason:"pin_expired_or_future" };
  let current;
  try { current=normalizeAddresses(currentAddresses); } catch { return { valid:false, reason:"unsafe_current_dns_set" }; }
  if (current.length!==pinSet.addresses.length || current.some((address,index)=>address!==pinSet.addresses[index])) return { valid:false, reason:"dns_pin_set_changed" };
  return { valid:true, reason:"exact_pin_match", addresses:[...pinSet.addresses] };
}
