import test from "node:test";
import assert from "node:assert/strict";
import { validateOutboundRedirectChain } from "./outbound-redirect-policy.js";

const start = "https://agent.example.com/.well-known/agent.json";

test("accepts bounded same-origin HTTPS redirect chains", () => {
  const result = validateOutboundRedirectChain(start, [
    "https://agent.example.com/card",
    "https://agent.example.com/v1/card"
  ]);
  assert.equal(result.allowed, true);
  assert.equal(result.finalUrl, "https://agent.example.com/v1/card");
  assert.equal(result.redirects.length, 2);
});

test("rejects cross-origin redirects even when the destination is HTTPS", () => {
  assert.throws(() => validateOutboundRedirectChain(start, [
    "https://other.example.com/card"
  ]), /cross-origin/);
});

test("rejects downgrade, credentials, fragments and non-default ports", () => {
  for (const url of [
    "http://agent.example.com/card",
    "https://user:pass@agent.example.com/card",
    "https://agent.example.com/card#fragment",
    "https://agent.example.com:8443/card"
  ]) assert.throws(() => validateOutboundRedirectChain(start, [url]));
});

test("rejects loops and excessive redirect counts", () => {
  assert.throws(() => validateOutboundRedirectChain(start, [start]), /loop/);
  assert.throws(() => validateOutboundRedirectChain(start, [
    "https://agent.example.com/a", "https://agent.example.com/b",
    "https://agent.example.com/c", "https://agent.example.com/d"
  ]), /limit/);
});

test("rejects malformed and non-canonical hostnames", () => {
  for (const url of ["not a url", "https://localhost/card", "https://agent.example.com./card"]) {
    assert.throws(() => validateOutboundRedirectChain(start, [url]));
  }
});
