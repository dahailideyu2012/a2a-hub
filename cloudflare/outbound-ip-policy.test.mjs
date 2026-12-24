import test from "node:test";
import assert from "node:assert/strict";
import { classifyOutboundAddress, validatePublicAddressSet } from "./outbound-ip-policy.js";
test("accepts ordinary public IPv4 addresses",()=>{assert.deepEqual(classifyOutboundAddress("8.8.8.8"),{valid:true,public:true,reason:null});assert.deepEqual(validatePublicAddressSet(["1.1.1.1","8.8.8.8"]),["1.1.1.1","8.8.8.8"]);});
test("rejects private, loopback, link-local and shared address ranges",()=>{for(const ip of ["10.0.0.1","127.0.0.1","169.254.1.1","172.16.0.1","192.168.1.1","100.64.0.1"])assert.equal(classifyOutboundAddress(ip).public,false);});
test("rejects documentation, benchmarking, multicast and reserved ranges",()=>{for(const ip of ["192.0.2.1","198.51.100.1","203.0.113.1","198.18.0.1","224.0.0.1","240.0.0.1"])assert.equal(classifyOutboundAddress(ip).public,false);});
test("rejects malformed, non-canonical and IPv6 addresses",()=>{for(const ip of ["256.1.1.1","01.2.3.4","1.2.3","::1","example.com",""])assert.equal(classifyOutboundAddress(ip).valid,false);});
test("rejects mixed public/private DNS answers and duplicate answers",()=>{assert.throws(()=>validatePublicAddressSet(["8.8.8.8","10.0.0.1"]),/non-public/);assert.throws(()=>validatePublicAddressSet(["8.8.8.8","8.8.8.8"]),/duplicate/);assert.throws(()=>validatePublicAddressSet([]),/size/);});
