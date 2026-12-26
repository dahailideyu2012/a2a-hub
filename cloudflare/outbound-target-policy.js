const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
function validHost(value) {
  return typeof value === "string" && value === value.toLowerCase() && HOST.test(value) &&
    !value.endsWith(".") && !/^\d+(?:\.\d+){3}$/.test(value);
}

/** Evaluates an outbound URL against an exact hostname allowlist; performs no network I/O. */
export function evaluateOutboundTarget({ url, allowedHosts } = {}) {
  if (typeof url !== "string" || url.length < 1 || url.length > 4096 ||
      !Array.isArray(allowedHosts) || allowedHosts.length < 1 || allowedHosts.length > 128 ||
      !allowedHosts.every(validHost) || new Set(allowedHosts).size !== allowedHosts.length)
    return Object.freeze({ allowed: false, reason: "input_invalid" });
  let parsed;
  try { parsed = new URL(url); } catch { return Object.freeze({ allowed: false, reason: "url_invalid" }); }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "" ||
      parsed.hash !== "" || (parsed.port !== "" && parsed.port !== "443") ||
      !validHost(parsed.hostname))
    return Object.freeze({ allowed: false, reason: "target_unsafe" });
  if (!allowedHosts.includes(parsed.hostname))
    return Object.freeze({ allowed: false, reason: "host_not_allowlisted" });
  return Object.freeze({ allowed: true, reason: "target_allowed", hostname: parsed.hostname,
    port: 443, path: parsed.pathname });
}
