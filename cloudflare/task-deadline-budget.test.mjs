import test from "node:test";
import assert from "node:assert/strict";
import {evaluateTaskDeadlineBudget as evaluate} from "./task-deadline-budget.js";
const base={taskId:"task1",tenantId:"tenant1",createdAt:10,deadlineAt:1000,now:100,maxRuntimeMs:500,safetyMarginMs:20};
test("returns the smaller of runtime and deadline budgets minus margin",()=>{const r=evaluate(base);assert.equal(r.allowed,true);assert.equal(r.remainingMs,380);assert.equal(r.expiresAt,480);});
test("rejects expired deadlines and exhausted runtime",()=>{assert.equal(evaluate({...base,now:1000}).reason,"deadline_exceeded");assert.equal(evaluate({...base,startedAt:90,maxRuntimeMs:10}).reason,"runtime_budget_exhausted");});
test("caps the budget at the task deadline",()=>{const r=evaluate({...base,deadlineAt:150});assert.equal(r.remainingMs,30);assert.equal(r.expiresAt,130);});
test("rejects malformed identities, times and unsafe budgets",()=>{for(const patch of [{taskId:""},{createdAt:-1},{deadlineAt:9},{startedAt:101},{maxRuntimeMs:0},{safetyMarginMs:501}])assert.equal(evaluate({...base,...patch}).allowed,false);});
