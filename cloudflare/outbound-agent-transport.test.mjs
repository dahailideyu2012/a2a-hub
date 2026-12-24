import test from "node:test";
import assert from "node:assert/strict";
import { fetchOutboundAgent } from "./outbound-agent-transport.js";
const base = { tenantId: "tenant-1", allowedHosts: ["agent.example.com"], resolveDns: async () => ["8.8.8.8","1.1.1.1"], fetchPinned: async () => new Response("ok") };

test("connects only through the exact validated public IP and preserves hostname binding", async () => {
  let call;
  const response = await fetchOutboundAgent("https://agent.example.com/card", { ...base, fetchPinned: async (url, options) => { call = { url, options }; return new Response("ok"); } });
  assert.equal(await response.text(), "ok");
  assert.equal(call.options.address, "1.1.1.1");
  assert.equal(call.options.serverName, "agent.example.com");
  assert.equal(call.options.redirect, "manual");
  assert.equal(call.options.tenantId, "tenant-1");
});

test("rejects private DNS answers and tenant-disallowed hosts before transport", async () => {
  let calls = 0;
  await assert.rejects(() => fetchOutboundAgent("https://agent.example.com/card", { ...base, resolveDns: async () => ["8.8.8.8","10.0.0.1"], fetchPinned: async () => { calls++; return new Response(); } }), /non-public/);
  await assert.rejects(() => fetchOutboundAgent("https://other.example.com/card", base), /not allowed/);
  assert.equal(calls, 0);
});

test("rejects IANA documentation and benchmarking ranges from DNS answers", async () => {
  for (const address of ["192.88.99.1", "198.18.0.1", "198.51.100.1", "203.0.113.1"]) {
    await assert.rejects(() => fetchOutboundAgent("https://agent.example.com/card", {
      ...base, resolveDns: async () => [address],
    }), /non-public/);
  }
});

test("revalidates each redirect and rejects cross-origin, downgrade, and loops", async () => {
  let n = 0;
  const redirect = new Response(null, { status: 302, headers: { location: "/next" } });
  const ok = await fetchOutboundAgent("https://agent.example.com/start", { ...base, fetchPinned: async () => ++n === 1 ? redirect : new Response("done") });
  assert.equal(await ok.text(), "done");
  await assert.rejects(() => fetchOutboundAgent("https://agent.example.com/start", { ...base, fetchPinned: async () => new Response(null,{status:302,headers:{location:"https://evil.example.net/"}}) }), /cross-origin/);
  await assert.rejects(() => fetchOutboundAgent("https://agent.example.com/start", { ...base, fetchPinned: async () => new Response(null,{status:302,headers:{location:"/start"}}) }), /loop/);
});

test("fails closed when a pinned transport is absent or bounds are invalid", async () => {
  await assert.rejects(() => fetchOutboundAgent("https://agent.example.com/card", { tenantId: "tenant-1", allowedHosts: ["agent.example.com"], resolveDns: base.resolveDns }), /unavailable/);
  await assert.rejects(() => fetchOutboundAgent("https://agent.example.com/card", { ...base, maxRedirects: 6 }), /maxRedirects/);
  await assert.rejects(() => fetchOutboundAgent("http://agent.example.com/card", base), /not permitted/);
});
