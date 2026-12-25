import test from "node:test";
import assert from "node:assert/strict";
import { createOutboundDnsPinSet, verifyOutboundDnsPinSet } from "./outbound-dns-pinning.js";
test("creates a short-lived immutable pin set for canonical public IPv4 answers",()=>{
 const pin=createOutboundDnsPinSet({hostname:"Agent.Example.",addresses:["8.8.8.8","1.1.1.1"],resolvedAt:100,expiresAt:130});
 assert.deepEqual(pin.addresses,["1.1.1.1","8.8.8.8"]);
 assert.equal(Object.isFrozen(pin.addresses),true);
 assert.equal(verifyOutboundDnsPinSet({pinSet:pin,hostname:"agent.example",currentAddresses:["8.8.8.8","1.1.1.1"],now:120}).valid,true);
});
test("rejects private, special, non-canonical, IPv6 and duplicate DNS answers",()=>{
 for(const address of ["127.0.0.1","10.0.0.1","169.254.1.1","192.168.1.2","100.64.0.1","224.0.0.1","::1","01.2.3.4"])
  assert.throws(()=>createOutboundDnsPinSet({hostname:"agent.example",addresses:[address],resolvedAt:1,expiresAt:2}),/public IPv4|canonical IPv4/);
 assert.throws(()=>createOutboundDnsPinSet({hostname:"agent.example",addresses:["10.255.255.255"],resolvedAt:1,expiresAt:2}),/public IPv4/);
 assert.doesNotThrow(()=>createOutboundDnsPinSet({hostname:"agent.example",addresses:["11.0.0.1"],resolvedAt:1,expiresAt:2}));
 assert.throws(()=>createOutboundDnsPinSet({hostname:"agent.example",addresses:["8.8.8.8","8.8.8.8"],resolvedAt:1,expiresAt:2}),/duplicate/);
});
test("rejects changed DNS sets, host mismatch and expired pins",()=>{
 const pin=createOutboundDnsPinSet({hostname:"agent.example",addresses:["8.8.8.8"],resolvedAt:10,expiresAt:20});
 assert.deepEqual(verifyOutboundDnsPinSet({pinSet:pin,hostname:"other.example",currentAddresses:["8.8.8.8"],now:15}),{valid:false,reason:"hostname_mismatch"});
 assert.deepEqual(verifyOutboundDnsPinSet({pinSet:pin,hostname:"agent.example",currentAddresses:["1.1.1.1"],now:15}),{valid:false,reason:"dns_pin_set_changed"});
 assert.deepEqual(verifyOutboundDnsPinSet({pinSet:pin,hostname:"agent.example",currentAddresses:["8.8.8.8"],now:21}),{valid:false,reason:"pin_expired_or_future"});
});
test("rejects excessive lifetime and oversized answer sets",()=>{
 assert.throws(()=>createOutboundDnsPinSet({hostname:"agent.example",addresses:["8.8.8.8"],resolvedAt:1,expiresAt:100}),/lifetime/);
 assert.throws(()=>createOutboundDnsPinSet({hostname:"agent.example",addresses:Array(17).fill("8.8.8.8"),resolvedAt:1,expiresAt:2}),/addresses/);
});
