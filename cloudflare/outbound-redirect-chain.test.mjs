import test from "node:test";
import assert from "node:assert/strict";
import { evaluateOutboundRedirectChain as evaluate } from "./outbound-redirect-chain.js";
const originUrl = "https://agent.example/start";

test("resolves relative redirects and permits same-origin HTTPS hops", () => {
  const result = evaluate({ originUrl, redirects: [{ status: 302, location: "/next" }, { status: 307, location: "../final" }] });
  assert.equal(result.allowed, true);
  assert.equal(result.finalUrl, "https://agent.example/final");
  assert.equal(result.hops.length, 2);
});
test("blocks cross-origin redirects unless explicitly allowlisted", () => {
  const redirects = [{ status: 302, location: "https://other.example/task" }];
  assert.equal(evaluate({ originUrl, redirects }).reason, "cross_origin_redirect_denied");
  assert.equal(evaluate({ originUrl, redirects, allowCrossOrigin: true, allowedHosts: ["other.example"] }).allowed, true);
  assert.equal(evaluate({ originUrl, redirects, allowCrossOrigin: true, allowedHosts: ["evil.example"] }).reason, "cross_origin_redirect_denied");
});
test("rejects unsafe schemes, credentials, local names and IP literals", () => {
  for (const location of ["http://agent.example/x", "https://user:pass@agent.example/x", "https://localhost/x", "https://127.0.0.1/x", "https://service.local/x", "javascript:alert(1)"]) {
    assert.equal(evaluate({ originUrl, redirects: [{ status: 302, location }] }).reason, "redirect_target_unsafe");
  }
});
test("rejects loops, invalid status codes and excessive hops", () => {
  assert.equal(evaluate({ originUrl, redirects: [{ status: 302, location: "/start" }] }).reason, "redirect_loop");
  assert.equal(evaluate({ originUrl, redirects: [{ status: 200, location: "/done" }] }).reason, "redirect_entry_invalid");
  assert.equal(evaluate({ originUrl, maxHops: 1, redirects: [{ status: 302, location: "/a" }, { status: 302, location: "/b" }] }).reason, "too_many_redirects");
});
test("validates origin and allowlist input", () => {
  assert.equal(evaluate({ originUrl: "http://agent.example" }).reason, "origin_url_unsafe");
  assert.throws(() => evaluate({ originUrl, allowedHosts: ["not a host"] }), /allowed host/);
});
