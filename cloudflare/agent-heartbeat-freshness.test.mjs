import test from "node:test";
import assert from "node:assert/strict";
import {evaluateAgentHeartbeatFreshness as evaluate} from "./agent-heartbeat-freshness.js";
const base={tenantId:"tenant1",agentId:"agent1",heartbeatAt:1000,now:1100,ttlMs:500};
test("accepts fresh and tolerated future heartbeats",()=>{assert.equal(evaluate(base).fresh,true);assert.equal(evaluate({...base,heartbeatAt:1110,maxFutureSkewMs:10}).fresh,true);});
test("rejects expired and excessive future heartbeats",()=>{assert.equal(evaluate({...base,now:1501}).reason,"heartbeat_expired");assert.equal(evaluate({...base,heartbeatAt:1200}).reason,"heartbeat_from_future");});
test("fails closed for malformed identity and unsafe timestamps",()=>{assert.equal(evaluate({...base,tenantId:""}).reason,"input_invalid");assert.equal(evaluate({...base,now:Number.MAX_SAFE_INTEGER+1}).reason,"input_invalid");});