import test from "node:test";
import assert from "node:assert/strict";
import { validateOutboundAgentUrl, validateOutboundRedirect } from "./outbound-url-policy.js";

const allowed = { allowedHosts: ["agents.example.net"] };

test("accepts public HTTPS DNS destinations and normalizes the URL", () => {
  const result = validateOutboundAgentUrl("https://AGENTS.example.net:443/a2a", allowed);
  assert.equal(result.hostname, "agents.example.net");
  assert.equal(result.port, "443");
  assert.equal(result.origin, "https://agents.example.net");
});

test("rejects non-HTTPS, credentials, fragments, IP literals and private/special IPv4", () => {
  for (const value of [
    "http://agents.example.net/a2a", "https://user:pass@agents.example.net/a2a",
    "https://agents.example.net/a2a#fragment", "https://127.0.0.1/a2a",
    "https://10.2.3.4/a2a", "https://172.16.0.1/a2a", "https://192.168.1.2/a2a",
    "https://169.254.169.254/latest/meta-data", "https://[::1]/a2a",
    "https://service.internal/a2a", "https://host.example/a2a:8443",
  ]) assert.throws(() => validateOutboundAgentUrl(value), undefined, value);
});

test("enforces port and hostname allowlist boundaries", () => {
  assert.throws(() => validateOutboundAgentUrl("https://agents.example.net:8443/a2a", allowed), e => e.code === "outbound_port_rejected");
  assert.throws(() => validateOutboundAgentUrl("https://evil.example.org/a2a", allowed), e => e.code === "outbound_host_not_allowlisted");
  assert.throws(() => validateOutboundAgentUrl("https://notagents.example.net.evil.org/a2a", allowed), e => e.code === "outbound_host_not_allowlisted");
});

test("redirect validation accepts same-origin only and revalidates the target", () => {
  assert.equal(validateOutboundRedirect("https://agents.example.net/start", "/next", allowed).url, "https://agents.example.net/next");
  assert.throws(() => validateOutboundRedirect("https://agents.example.net/start", "https://evil.example.org/next", allowed), e => e.code === "outbound_host_not_allowlisted");
  assert.throws(() => validateOutboundRedirect("https://agents.example.net/start", "https://agents.example.net:8443/next", allowed), e => e.code === "outbound_port_rejected");
});
