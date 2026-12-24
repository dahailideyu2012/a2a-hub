function parseSafeUrl(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 2048) {
    throw new TypeError("URL is invalid");
  }
  let url;
  try { url = new URL(value); } catch { throw new TypeError("URL is invalid"); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw new TypeError("URL must be credential-free HTTPS without a fragment");
  }
  if (url.port && url.port !== "443") throw new TypeError("URL port is not allowed");
  if (url.hostname.endsWith(".") || url.hostname.includes("%") || !url.hostname.includes(".")) {
    throw new TypeError("URL hostname is not canonical");
  }
  return url;
}

export function validateOutboundRedirectChain(initialUrl, redirectUrls, { maxRedirects = 3 } = {}) {
  if (!Array.isArray(redirectUrls) || !Number.isInteger(maxRedirects) || maxRedirects < 0 || maxRedirects > 5) {
    throw new RangeError("redirect policy bounds are invalid");
  }
  if (redirectUrls.length > maxRedirects) throw new RangeError("redirect limit exceeded");
  const initial = parseSafeUrl(initialUrl);
  let previous = initial;
  const visited = new Set([initial.href]);
  const chain = [];
  for (const raw of redirectUrls) {
    const next = parseSafeUrl(raw);
    if (next.origin !== initial.origin) throw new TypeError("cross-origin redirect is not allowed");
    if (next.origin !== previous.origin) throw new TypeError("redirect origin changed");
    if (visited.has(next.href)) throw new TypeError("redirect loop detected");
    visited.add(next.href);
    chain.push(next.href);
    previous = next;
  }
  return { allowed: true, origin: initial.origin, finalUrl: previous.href, redirects: chain };
}
