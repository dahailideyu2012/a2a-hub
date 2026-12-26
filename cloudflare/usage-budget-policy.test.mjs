import test from "node:test";
import assert from "node:assert/strict";
import {evaluateUsageBudget as evaluate} from "./usage-budget-policy.js";
const base={tenantId:"tenant1",periodId:"2026-12",limitUnits:1000,consumedUnits:300,reservedUnits:200,requestedUnits:100,maxRequestUnits:500};
test("allows a request within the remaining tenant budget",()=>{const r=evaluate(base);assert.equal(r.allowed,true);assert.equal(r.remainingUnits,400);assert.equal(r.reservationUnits,100);});
test("rejects requests beyond available budget and per-request cap",()=>{assert.equal(evaluate({...base,requestedUnits:501}).reason,"input_invalid");assert.equal(evaluate({...base,requestedUnits:501,maxRequestUnits:1000}).reason,"insufficient_budget");});
test("fails closed when existing usage already exceeds the limit",()=>{assert.equal(evaluate({...base,consumedUnits:900,reservedUnits:200}).reason,"budget_already_exhausted");});
test("rejects invalid tenant, period and integer boundaries",()=>{for(const patch of [{tenantId:""},{periodId:""},{requestedUnits:0},{limitUnits:-1},{requestedUnits:Number.MAX_SAFE_INTEGER+1}])assert.equal(evaluate({...base,...patch}).allowed,false);});
