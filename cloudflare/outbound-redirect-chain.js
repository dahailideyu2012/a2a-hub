const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))*$/;
function denied(reason, hops = []) { return Object.freeze({ allowed: false, reason, hops: Object.freeze([...hops]) }); }
function safeUrl(value, base) {
  let url;
  try { url = base ? new URL(value, base) : new URL(value); } catch { return null; }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (url.protocol !== "https:" || url.username || url.password || url.hash || (url.port && url.port !== "443")) return null;
  if (!HOST.test(hostname) || hostname.includes("..") || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) return null;
  if (hostname.includes(":") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) return null;
  url.hostname = hostname;
  return url;
}
export function evaluateOutboundRedirectChain({ originUrl, redirects = [], maxHops = 5, allowedHosts = [], allowCrossOrigin = false } = {}) {
  if (!Array.isArray(redirects) || !Array.isArray(allowedHosts)) throw new TypeError("redirects and allowedHosts must be arrays");
  if (!Number.isSafeInteger(maxHops) || maxHops < 0 || maxHops > 10) throw new RangeError("maxHops is invalid");
  if (redirects.length > maxHops) return denied("too_many_redirects");
  const origin = safeUrl(originUrl);
  if (!origin) return denied("origin_url_unsafe");
  const allowed = new Set(allowedHosts.map(host => {
    if (typeof host !== "string" || !HOST.test(host.toLowerCase())) throw new TypeError("allowed host is invalid");
    return host.toLowerCase().replace(/\.$/, "");
  }));
  if (allowed.size !== allowedHosts.length) throw new TypeError("allowedHosts contains duplicates");
  let current = origin;
  const visited = new Set([origin.href]);
  const hops = [];
  for (const item of redirects) {
    if (!item || typeof item !== "object" || !REDIRECT_STATUS.has(item.status) || typeof item.location !== "string" || !item.location.trim() || item.location.length > 2048) return denied("redirect_entry_invalid", hops);
    const next = safeUrl(item.location, current);
    if (!next) return denied("redirect_target_unsafe", hops);
    if (visited.has(next.href)) return denied("redirect_loop", hops);
    const sameOrigin = next.origin === origin.origin;
    if (!sameOrigin && (!allowCrossOrigin || !allowed.has(next.hostname))) return denied("cross_origin_redirect_denied", hops);
    visited.add(next.href);
    hops.push(Object.freeze({ status: item.status, from: current.href, to: next.href, crossOrigin: !sameOrigin }));
    current = next;
  }
  return Object.freeze({ allowed: true, reason: "redirect_chain_valid", finalUrl: current.href, hops: Object.freeze(hops) });
}
