import test from "node:test";
import assert from "node:assert/strict";
import {evaluateAgentRegistrationTransition as evaluate} from "./agent-registration-lifecycle.js";
const base={tenantId:"tenant1",agentId:"agent1",now:100,generation:0,expectedGeneration:0};
test("registers, suspends, resumes and revokes with monotonic generations",()=>{
 const registered=evaluate({...base,action:"register"});
 assert.equal(registered.nextStatus,"active"); assert.equal(registered.nextGeneration,1);
 const suspended=evaluate({...base,action:"suspend",currentStatus:"active",generation:1,expectedGeneration:1,registeredAt:90,lastHeartbeatAt:95});
 assert.equal(suspended.nextStatus,"suspended"); assert.equal(suspended.nextGeneration,2);
 const resumed=evaluate({...base,action:"resume",currentStatus:"suspended",generation:2,expectedGeneration:2,registeredAt:90,lastHeartbeatAt:95});
 assert.equal(resumed.nextStatus,"active"); assert.equal(resumed.nextGeneration,3);
 const revoked=evaluate({...base,action:"revoke",currentStatus:"active",generation:3,expectedGeneration:3,registeredAt:90,lastHeartbeatAt:100});
 assert.equal(revoked.nextStatus,"revoked"); assert.equal(revoked.nextGeneration,4);
});
test("heartbeat is monotonic without changing registration generation",()=>{
 const result=evaluate({...base,action:"heartbeat",currentStatus:"active",generation:4,expectedGeneration:4,registeredAt:50,lastHeartbeatAt:90});
 assert.equal(result.lastHeartbeatAt,100); assert.equal(result.nextGeneration,4);
 assert.equal(evaluate({...base,action:"heartbeat",currentStatus:"active",generation:4,expectedGeneration:4,registeredAt:50,lastHeartbeatAt:101}).reason,"heartbeat_out_of_order");
});
test("rejects stale generations, illegal transitions and invalid identities",()=>{
 assert.equal(evaluate({...base,action:"suspend",currentStatus:"active",generation:2,expectedGeneration:1,registeredAt:50}).reason,"input_invalid");
 assert.equal(evaluate({...base,action:"resume",currentStatus:"active",generation:1,expectedGeneration:1,registeredAt:50}).reason,"transition_not_allowed");
 assert.equal(evaluate({...base,tenantId:"../x",action:"register"}).reason,"input_invalid");
});
