import test from "node:test";
import assert from "node:assert/strict";
import { createOutboundDnsPinSet, isOutboundAddressPinned } from "./outbound-dns-pin-policy.js";
test("creates a sorted short-lived pin set for public canonical IPv4 answers", () => {
  const pin = createOutboundDnsPinSet("agent.example.com", ["8.8.8.8", "1.1.1.1"], { resolvedAt: 100, ttlSeconds: 30 });
  assert.deepEqual(pin.addresses, ["1.1.1.1", "8.8.8.8"]);
  assert.equal(pin.expiresAt, 130);
});
test("allows only the exact hostname and an address inside the live pin set", () => {
  const pin = createOutboundDnsPinSet("agent.example.com", ["8.8.8.8"], { resolvedAt: 100 });
  assert.equal(isOutboundAddressPinned(pin, "agent.example.com", "8.8.8.8", 101), true);
  assert.equal(isOutboundAddressPinned(pin, "other.example.com", "8.8.8.8", 101), false);
  assert.equal(isOutboundAddressPinned(pin, "agent.example.com", "1.1.1.1", 101), false);
  assert.equal(isOutboundAddressPinned(pin, "agent.example.com", "8.8.8.8", 160), false);
});
test("rejects private, loopback, link-local, shared and reserved ranges", () => {
  for (const ip of ["10.0.0.1", "127.0.0.1", "169.254.1.1", "172.16.0.1", "192.168.1.1", "100.64.0.1", "224.0.0.1", "240.0.0.1"]) {
    assert.throws(() => createOutboundDnsPinSet("agent.example.com", [ip], { resolvedAt: 1 }), /not public/);
  }
});
test("rejects IPv6, malformed, duplicate and excessive DNS answers", () => {
  for (const ip of ["::1", "256.1.1.1", "01.2.3.4", "example.com"]) {
    assert.throws(() => createOutboundDnsPinSet("agent.example.com", [ip], { resolvedAt: 1 }));
  }
  assert.throws(() => createOutboundDnsPinSet("agent.example.com", ["8.8.8.8", "8.8.8.8"], { resolvedAt: 1 }), /duplicate/);
  assert.throws(() => createOutboundDnsPinSet("agent.example.com", [], { resolvedAt: 1 }), /count/);
});
test("rejects non-canonical hostnames and TTLs outside 1–300 seconds", () => {
  for (const host of ["Agent.example.com", "agent.example.com.", "localhost", "https://agent.example.com"]) {
    assert.throws(() => createOutboundDnsPinSet(host, ["8.8.8.8"], { resolvedAt: 1 }));
  }
  assert.throws(() => createOutboundDnsPinSet("agent.example.com", ["8.8.8.8"], { resolvedAt: 1, ttlSeconds: 301 }), /ttlSeconds/);
});
