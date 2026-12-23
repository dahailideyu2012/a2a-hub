const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const DNS_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const DEFAULT_PORTS = new Set(["", "443"]);

function invalid(message, code = "outbound_url_rejected") {
  const error = new TypeError(message);
  error.code = code;
  return error;
}

function isPrivateOrSpecialIpv4(host) {
  if (!IPV4.test(host)) return false;
  const parts = host.split(".").map(Number);
  if (parts.some(part => part < 0 || part > 255)) return true;
  const [a, b] = parts;
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0) || (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51) || (a === 203 && b === 0);
}

function normalizeHostname(hostname) {
  return hostname.toLowerCase().replace(/\.$/, "");
}

function validateHostname(hostname) {
  const host = normalizeHostname(hostname);
  if (!host || host.length > 253 || host.includes(":") || host.startsWith("[") ||
      IPV4.test(host) || isPrivateOrSpecialIpv4(host) || !host.includes(".")) {
    throw invalid("outbound hostname must be a public DNS name", "outbound_host_rejected");
  }
  const labels = host.split(".");
  if (labels.some(label => !DNS_LABEL.test(label)) || labels.at(-1).length < 2) {
    throw invalid("outbound hostname is malformed", "outbound_host_rejected");
  }
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
      host.endsWith(".internal") || host.endsWith(".test") || host.endsWith(".invalid") ||
      host.endsWith(".example") || host.endsWith(".onion")) {
    throw invalid("outbound hostname uses a non-public suffix", "outbound_host_rejected");
  }
  return host;
}

function hostAllowed(host, allowlist) {
  if (!allowlist) return true;
  if (!Array.isArray(allowlist) || allowlist.length === 0) throw new TypeError("allowlist must be a non-empty array");
  return allowlist.some(entry => {
    if (typeof entry !== "string" || !entry.trim()) return false;
    const candidate = normalizeHostname(entry.trim());
    return host === candidate || host.endsWith(`.${candidate}`);
  });
}

/** Syntactic destination policy only; DNS resolution/pinning remains the caller's responsibility. */
export function validateOutboundAgentUrl(value, { allowedPorts = DEFAULT_PORTS, allowedHosts = null } = {}) {
  let url;
  try { url = new URL(value); } catch { throw invalid("outbound URL must be absolute", "outbound_url_invalid"); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw invalid("outbound URL must use credential-free HTTPS without a fragment");
  }
  const host = validateHostname(url.hostname);
  if (!allowedPorts || typeof allowedPorts.has !== "function" || !allowedPorts.has(url.port)) {
    throw invalid("outbound URL port is not allowed", "outbound_port_rejected");
  }
  if (!hostAllowed(host, allowedHosts)) throw invalid("outbound hostname is not allowlisted", "outbound_host_not_allowlisted");
  return Object.freeze({ url: url.toString(), origin: url.origin, hostname: host, port: url.port || "443" });
}

/** Rejects redirects by default; callers may opt into a separately validated same-origin target. */
export function validateOutboundRedirect(source, location, options = {}) {
  const from = validateOutboundAgentUrl(source, options);
  let target;
  try { target = new URL(location, from.url); } catch { throw invalid("redirect target is invalid", "outbound_redirect_rejected"); }
  const to = validateOutboundAgentUrl(target.toString(), options);
  if (to.origin !== from.origin) throw invalid("cross-origin outbound redirects are rejected", "outbound_redirect_rejected");
  return to;
}
