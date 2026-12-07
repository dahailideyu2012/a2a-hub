import test from "node:test";
import assert from "node:assert/strict";
import { getSubscription, transitionSubscription, scheduleSubscriptionCancellation, handleSubscriptionRequest } from "./billing-subscriptions.js";
function mock({current={status:"active"},results=[{meta:{changes:1}},{meta:{changes:1}}],row=null}={}){
 const calls=[];return {calls,prepare(sql){return {sql,args:[],bind(...args){this.args=args;return this;},async first(){calls.push({sql,args:this.args});return sql.startsWith("SELECT status FROM subscriptions")?current:(sql.includes("FROM subscriptions WHERE tenant_id=?")?row:null);}};},async batch(stmts){calls.push(...stmts.map(s=>({sql:s.sql,args:s.args})));return results;}};
}
test("subscription reads are tenant-scoped and never return provider secrets",async()=>{
 const db=mock({row:{id:"sub-1",provider:"stripe",provider_subscription_id:"remote-1",plan_code:"pro",status:"active",current_period_start:1,current_period_end:2,cancel_at_period_end:0,created_at:1,updated_at:2}});
 const value=await getSubscription(db,"tenant-1");
 assert.equal(value.planCode,"pro");assert.equal(value.cancelAtPeriodEnd,false);
 assert.match(db.calls[0].sql,/WHERE tenant_id=\?/);
});
test("subscription transition validates state graph and appends event in one batch",async()=>{
 const db=mock();const result=await transitionSubscription(db,{tenantId:"tenant-1",subscriptionId:"sub-1",toStatus:"past_due",idempotencyKey:"evt-1",metadata:{source:"provider"},now:10});
 assert.equal(result.changed,true);assert.equal(db.calls.length,3);
 assert.match(db.calls[0].sql,/WHERE tenant_id=\? AND id=\? AND status=\?/);
 assert.match(db.calls[1].sql,/subscription.status_changed/);
 await assert.rejects(()=>transitionSubscription(db,{tenantId:"tenant-1",subscriptionId:"sub-1",toStatus:"trialing",idempotencyKey:"evt-2"}),e=>e.code==="invalid_subscription_transition");
});
test("subscription transition rejects sensitive metadata and invalid statuses",async()=>{
 const db=mock();
 await assert.rejects(()=>transitionSubscription(db,{tenantId:"tenant-1",subscriptionId:"sub-1",toStatus:"active",idempotencyKey:"evt-1",metadata:{nested:{apiKey:"secret"}}}),/sensitive/);
 await assert.rejects(()=>transitionSubscription(db,{tenantId:"tenant-1",subscriptionId:"sub-1",toStatus:"unknown",idempotencyKey:"evt-2"}),/status is invalid/);
});
test("cancellation schedules end-of-period instead of immediate termination",async()=>{
 const db=mock();const result=await scheduleSubscriptionCancellation(db,{tenantId:"tenant-1",subscriptionId:"sub-1",idempotencyKey:"cancel-1",now:10});
 assert.equal(result.scheduled,true);assert.match(db.calls[0].sql,/cancel_at_period_end=1/);assert.match(db.calls[0].sql,/status IN \('trialing','active','past_due'\)/);
 assert.match(db.calls[1].sql,/subscription.cancellation_scheduled/);
});
test("billing routes enforce scopes before database access",async()=>{
 const db=mock();const response=await handleSubscriptionRequest(new Request("https://hub/v1/billing/subscription"),db,{tenantId:"tenant-1",scopes:[]});
 assert.equal(response.status,403);assert.equal(db.calls.length,0);
});
