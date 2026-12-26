import test from "node:test";
import assert from "node:assert/strict";
import {evaluateWebhookRequestBinding as evaluate} from "./webhook-request-binding.js";
const base={tenantId:"tenant1",signedTenantId:"tenant1",audience:"hub-api",expectedAudience:"hub-api",method:"POST",signedMethod:"POST",path:"/v1/hooks/events",signedPath:"/v1/hooks/events",requiredScope:"webhook:write",grantedScopes:["webhook:write","events:read"]};
test("accepts exact tenant, audience, method, path and scope binding",()=>assert.equal(evaluate(base).bound,true));
test("rejects each mismatched signed request dimension",()=>{
 assert.equal(evaluate({...base,signedTenantId:"tenant2"}).reason,"tenant_mismatch");
 assert.equal(evaluate({...base,audience:"other"}).reason,"audience_mismatch");
 assert.equal(evaluate({...base,signedMethod:"PUT"}).reason,"method_mismatch");
 assert.equal(evaluate({...base,signedPath:"/v1/hooks/other"}).reason,"path_mismatch");
 assert.equal(evaluate({...base,grantedScopes:["events:read"]}).reason,"scope_missing");
});
test("rejects non-canonical paths, wildcard scopes and malformed methods",()=>{
 assert.equal(evaluate({...base,path:"/v1/../admin"}).reason,"input_invalid");
 assert.equal(evaluate({...base,grantedScopes:["*"]}).reason,"input_invalid");
 assert.equal(evaluate({...base,method:"post"}).reason,"input_invalid");
});
