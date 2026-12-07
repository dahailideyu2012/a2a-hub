import test from "node:test";
import assert from "node:assert/strict";
import {scheduleSubscriptionCancellation,listSubscriptionLifecycleEvents,handleBillingLifecycleRequest} from "./billing-lifecycle.js";

function mock({firstRows=[],allRows=[],batchResults=[{meta:{changes:1}},{meta:{changes:1}},{meta:{changes:1}}]}={}){
  const calls=[];
  return {calls,prepare(sql){return {sql,args:[],bind(...args){this.args=args;return this;},async first(){calls.push({kind:"first",sql,args:this.args});return firstRows.shift()??null;},async all(){calls.push({kind:"all",sql,args:this.args});return {results:allRows};},async run(){calls.push({kind:"run",sql,args:this.args});return {meta:{changes:1}};}};},
    async batch(statements){calls.push(...statements.map(s=>({kind:"batch",sql:s.sql,args:s.args})));return batchResults;},
    async run(sql,args=[]){calls.push({kind:"run",sql,args});return {meta:{changes:1}};}};
}

test("cancellation uses one atomic D1 batch and preserves current status",async()=>{
  const db=mock({firstRows:[null,{status:"active",cancel_at_period_end:0}]});
  const result=await scheduleSubscriptionCancellation(db,{tenantId:"tenant-1",subscriptionId:"sub-1",idempotencyKey:"cancel-1",now:100});
  assert.equal(result.scheduled,true);assert.equal(result.replayed,false);
  const writes=db.calls.filter(c=>c.kind==="batch");
  assert.equal(writes.length,3);
  assert.match(writes[0].sql,/INSERT INTO subscription_lifecycle_events/);
  assert.match(writes[0].sql,/tenant_id=\? AND id=\?/);
  assert.match(writes[1].sql,/cancel_at_period_end=1/);
  assert.match(writes[1].sql,/changes\(\)=1/);
  assert.match(writes[2].sql,/status='applied'/);
  assert.match(writes[2].sql,/changes\(\)=1/);
});

test("same idempotency key replays; cross-operation reuse conflicts",async()=>{
  const replay=mock({firstRows:[{subscription_id:"sub-1",event_type:"subscription.cancellation_scheduled",status:"applied"}]});
  assert.deepEqual(await scheduleSubscriptionCancellation(replay,{tenantId:"tenant-1",subscriptionId:"sub-1",idempotencyKey:"cancel-1"}),{scheduled:true,replayed:true});
  assert.equal(replay.calls.length,1);
  const conflict=mock({firstRows:[{subscription_id:"sub-2",event_type:"subscription.cancellation_scheduled",status:"applied"}]});
  await assert.rejects(()=>scheduleSubscriptionCancellation(conflict,{tenantId:"tenant-1",subscriptionId:"sub-1",idempotencyKey:"cancel-1"}),e=>e.code==="idempotency_conflict");
});

test("canceled and already scheduled subscriptions are not cancellable",async()=>{
  for(const current of [{status:"canceled",cancel_at_period_end:0},{status:"active",cancel_at_period_end:1}]){
    const db=mock({firstRows:[null,current]});
    await assert.rejects(()=>scheduleSubscriptionCancellation(db,{tenantId:"tenant-1",subscriptionId:"sub-1",idempotencyKey:"cancel-2"}),e=>e.code==="subscription_not_cancellable");
    assert.equal(db.calls.filter(c=>c.kind==="batch").length,0);
  }
});

test("event history is tenant and subscription scoped with bounded cursor",async()=>{
  const db=mock({allRows:[{id:"evt-1",event_type:"subscription.cancellation_scheduled",from_status:"active",to_status:"active",idempotency_key:"cancel-1",metadata_json:"{}",occurred_at:10}]});
  const result=await listSubscriptionLifecycleEvents(db,{tenantId:"tenant-1",subscriptionId:"sub-1",limit:5});
  assert.equal(result.items.length,1);assert.equal(result.items[0].occurredAt,10);
  assert.match(db.calls[0].sql,/WHERE tenant_id=\? AND subscription_id=\? AND status='applied' AND id>\?/);
  assert.deepEqual(db.calls[0].args,["tenant-1","sub-1","",6]);
});

test("billing:write denial occurs before any database access",async()=>{
  const db=mock();
  const response=await handleBillingLifecycleRequest(new Request("https://hub/v1/billing/subscriptions/sub-1/cancel",{method:"POST",body:JSON.stringify({idempotencyKey:"cancel-1"})}),db,{tenantId:"tenant-1",scopes:["billing:read"]});
  assert.equal(response.status,403);assert.equal(db.calls.length,0);
});

test("cancel endpoint validates method, body and idempotency key",async()=>{
  const db=mock();
  const get=await handleBillingLifecycleRequest(new Request("https://hub/v1/billing/subscriptions/sub-1/cancel"),db,{tenantId:"tenant-1",scopes:["billing:read"]});
  assert.equal(get.status,405);
  const bad=await handleBillingLifecycleRequest(new Request("https://hub/v1/billing/subscriptions/sub-1/cancel",{method:"POST",body:"{}"}),db,{tenantId:"tenant-1",scopes:["billing:write"]});
  assert.equal(bad.status,400);
});

test("failed conditional update is recorded as rejected and never exposed in event history",async()=>{
  const db=mock({firstRows:[null,{status:"active",cancel_at_period_end:0}],batchResults:[{meta:{changes:1}},{meta:{changes:0}},{meta:{changes:0}}]});
  await assert.rejects(()=>scheduleSubscriptionCancellation(db,{tenantId:"tenant-1",subscriptionId:"sub-1",idempotencyKey:"cancel-race",now:100}),e=>e.code==="subscription_transition_conflict");
  assert.equal(db.calls.filter(c=>c.kind==="run").length,1);
  assert.match(db.calls.at(-1).sql,/status='rejected'/);
});
