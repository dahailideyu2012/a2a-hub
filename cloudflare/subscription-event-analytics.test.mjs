import test from "node:test";
import assert from "node:assert/strict";
import {getSubscriptionEventDailySummary,getSubscriptionTransitionSummary,getSubscriptionEventTypeSummary} from "./subscription-event-analytics.js";
function dbMock(rows=[]){const calls=[];return {calls,prepare(sql){return {bind(...args){return {async all(){calls.push({sql,args});return {results:rows};}};}};}};}
test("subscription event daily summary groups UTC transitions without subscription identifiers",async()=>{
 const db=dbMock([{day:"2026-12-20",event_type:"subscription.updated",from_status:"active",to_status:"past_due",event_count:2}]);
 const r=await getSubscriptionEventDailySummary(db,"tenant-1",{since:100,until:200});
 assert.deepEqual(r.days,[{day:"2026-12-20",eventType:"subscription.updated",fromStatus:"active",toStatus:"past_due",eventCount:2}]);
 assert.deepEqual(db.calls[0].args,["tenant-1",100,200]);assert.match(db.calls[0].sql,/strftime\('%Y-%m-%d'/);
 assert.match(db.calls[0].sql,/WHERE tenant_id=\?/);assert.doesNotMatch(db.calls[0].sql,/subscription_id|idempotency_key/);
});
test("subscription transition summary is tenant-fenced and deterministic",async()=>{
 const db=dbMock([{event_type:"subscription.cancellation_scheduled",from_status:"active",to_status:"active",event_count:1,first_occurred_at:100,last_occurred_at:100}]);
 const r=await getSubscriptionTransitionSummary(db,"tenant-1",{since:100,until:200});
 assert.equal(r.groups[0].eventCount,1);assert.deepEqual(db.calls[0].args,["tenant-1",100,200]);
 assert.match(db.calls[0].sql,/GROUP BY event_type,from_status,to_status/);
});
test("subscription event type summary aggregates event counts and time bounds",async()=>{
 const db=dbMock([{event_type:"subscription.created",event_count:3,first_occurred_at:100,last_occurred_at:190}]);
 const r=await getSubscriptionEventTypeSummary(db,"tenant-1",{since:100,until:200});
 assert.deepEqual(r.groups,[{eventType:"subscription.created",eventCount:3,firstOccurredAt:100,lastOccurredAt:190}]);
 assert.match(db.calls[0].sql,/GROUP BY event_type/);
});
test("subscription event analytics reject invalid tenants and ranges before DB",async()=>{
 const db=dbMock();await assert.rejects(()=>getSubscriptionEventDailySummary(db,"bad tenant",{since:0,until:1}),/tenantId/);
 await assert.rejects(()=>getSubscriptionTransitionSummary(db,"tenant-1",{since:0,until:367*86400}),/366 days/);
 await assert.rejects(()=>getSubscriptionEventTypeSummary(db,"tenant-1",{since:2,until:2}),/range/);
 assert.equal(db.calls.length,0);
});
