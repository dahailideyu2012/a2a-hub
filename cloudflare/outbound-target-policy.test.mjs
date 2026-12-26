import test from "node:test";
import assert from "node:assert/strict";
import {evaluateOutboundTarget as evaluate} from "./outbound-target-policy.js";
const base={allowedHosts:["api.partner.example"],url:"https://api.partner.example/v1/tasks"};
test("allows exact HTTPS allowlisted hosts",()=>{
 const result=evaluate(base);
 assert.equal(result.allowed,true); assert.equal(result.hostname,"api.partner.example");
});
test("rejects non-HTTPS, credentials, fragments, unsafe ports and non-allowlisted hosts",()=>{
 for (const url of ["http://api.partner.example/x","https://user@api.partner.example/x",
  "https://api.partner.example/x#fragment","https://api.partner.example:8443/x",
  "https://other.example/x","https://127.0.0.1/x","https://localhost/x"])
   assert.notEqual(evaluate({...base,url}).allowed,true,url);
});
test("rejects malformed allowlists and ambiguous host spellings",()=>{
 assert.equal(evaluate({...base,allowedHosts:["API.PARTNER.EXAMPLE"]}).reason,"input_invalid");
 assert.equal(evaluate({...base,allowedHosts:["api.partner.example","api.partner.example"]}).reason,"input_invalid");
 assert.equal(evaluate({...base,url:"https://api.partner.example./x"}).allowed,false);
});
