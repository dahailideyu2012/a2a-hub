import test from "node:test";
import assert from "node:assert/strict";
import {getSubscription,listBillingInvoices,listBillingProviderEvents,applyVerifiedSubscriptionEvent,upsertInvoiceSnapshot,handleBillingReadRequest} from "./subscription-billing.js";
function dbMock({firstRows=[],allRows=[],changes=1,batchResults=[{meta:{changes:1}},{meta:{changes:1}},{meta:{changes:1}},{meta:{changes:1}}]}={}){
 const calls=[];
 return {calls,prepare(sql){return {sql,args:[],bind(...args){this.args=args;return this;},async first(){calls.push({kind:"first",sql,args:this.args});return firstRows.shift()??null;},async all(){calls.push({kind:"all",sql,args:this.args});return {results:allRows};},async run(){calls.push({kind:"run",sql,args:this.args});return {meta:{changes}};}};},
  async batch(statements){calls.push(...statements.map(s=>({kind:"batch",sql:s.sql,args:s.args})));return batchResults;}};
}
const event={verified:true,provider:"stripe",providerEventId:"evt_123",tenantId:"tenant-1",providerSubscriptionId:"sub_1",type:"subscription.updated",planCode:"pro",status:"active",payloadDigest:"a".repeat(64),currentPeriodStart:100,currentPeriodEnd:200};
test("subscription snapshot is always tenant scoped and projects entitlement units",async()=>{
 const db=dbMock({firstRows:[{id:"s1",plan_code:"pro",status:"active",provider:"stripe",provider_subscription_id:"sub1",current_period_start:10,current_period_end:20,cancel_at_period_end:0,canceled_at:null,created_at:1,updated_at:2,included_units:100000}]});
 const out=await getSubscription(db,"tenant-1");
 assert.equal(out.includedUnits,100000);
 assert.match(db.calls[0].sql,/WHERE s\.tenant_id=\?/);
 assert.deepEqual(db.calls[0].args,["tenant-1"]);
});
test("provider events require verified signature and digest before any DB write",async()=>{
 const db=dbMock();
 await assert.rejects(()=>applyVerifiedSubscriptionEvent(db,{...event,verified:false}),/signature-verified/);
 assert.equal(db.calls.length,0);
 await assert.rejects(()=>applyVerifiedSubscriptionEvent(db,{...event,payloadDigest:"bad"}),/SHA-256/);
 assert.equal(db.calls.length,0);
});
test("provider event is idempotent and rejects event-id payload collision",async()=>{
 const replay=dbMock({changes:0,firstRows:[{tenant_id:"tenant-1",payload_digest:"a".repeat(64),status:"applied"}]});
 const out=await applyVerifiedSubscriptionEvent(replay,event,150);
 assert.deepEqual(out,{applied:true,replayed:true});
 const collision=dbMock({changes:0,firstRows:[{tenant_id:"tenant-2",payload_digest:"b".repeat(64),status:"applied"}]});
 await assert.rejects(()=>applyVerifiedSubscriptionEvent(collision,event,150),e=>e.code==="event_conflict");
});
test("subscription status transitions reject canceled-to-active resurrection before writes",async()=>{
 const db=dbMock({firstRows:[null,{id:"s1",status:"canceled"}]});
 const out=await applyVerifiedSubscriptionEvent(db,event,150);
 assert.deepEqual(out,{applied:false,replayed:false,reason:"invalid_status_transition"});
 assert.equal(db.calls.some(c=>c.kind==="batch"),false);
});
test("invoice snapshots validate integer minor units and currency",async()=>{
 const db=dbMock();
 await assert.rejects(()=>upsertInvoiceSnapshot(db,{tenantId:"tenant-1",provider:"stripe",providerInvoiceId:"inv1",currency:"USD",status:"paid",amountDue:100,amountPaid:101}),/cannot exceed/);
 await assert.rejects(()=>upsertInvoiceSnapshot(db,{tenantId:"tenant-1",provider:"stripe",providerInvoiceId:"inv1",currency:"usd",status:"paid",amountDue:100,amountPaid:50}),/uppercase/);
 assert.equal(db.calls.length,0);
});
test("invoice listing uses tenant predicate and bounded cursor",async()=>{
 const db=dbMock({allRows:[{id:"i1",provider_invoice_id:"in1",status:"paid",currency:"USD",amount_due:100,amount_paid:100,created_at:1}]});
 const out=await listBillingInvoices(db,"tenant-1",{limit:10});
 assert.equal(out.items[0].amountPaid,100);
 assert.ok(db.calls[0].sql.includes("WHERE tenant_id=? AND id>?"));
 assert.deepEqual(db.calls[0].args,["tenant-1","",11]);
});
test("billing read endpoints enforce scope before DB",async()=>{
 const db=dbMock();
 const response=await handleBillingReadRequest(new Request("https://hub/v1/billing/subscription"),db,{tenantId:"tenant-1",scopes:[]});
 assert.equal(response.status,403);
 assert.equal(db.calls.length,0);
});

test("invoice upsert cannot overwrite a provider invoice owned by another tenant",async()=>{
 const db=dbMock({changes:0,firstRows:[{tenant_id:"tenant-2"}]});
 await assert.rejects(()=>upsertInvoiceSnapshot(db,{tenantId:"tenant-1",provider:"stripe",providerInvoiceId:"inv-shared",currency:"USD",status:"paid",amountDue:100,amountPaid:100}),e=>e.code==="invoice_conflict");
 assert.match(db.calls[0].sql,/WHERE billing_invoices\.tenant_id=excluded\.tenant_id/);
 assert.equal(db.calls[1].args[0],"stripe");
 assert.equal(db.calls[1].args[1],"inv-shared");
});

test("verified subscription event applies all tenant, subscription and ledger writes in one fenced batch",async()=>{
 const db=dbMock({firstRows:[null,null]});
 const out=await applyVerifiedSubscriptionEvent(db,event,150);
 assert.equal(out.applied,true);assert.equal(out.replayed,false);
 const writes=db.calls.filter(c=>c.kind==="batch");
 assert.equal(writes.length,4);
 assert.match(writes[0].sql,/billing_provider_events/);
 assert.match(writes[1].sql,/changes\(\)=1/);
 assert.match(writes[2].sql,/changes\(\)=1/);
 assert.match(writes[3].sql,/status='applied'.*changes\(\)=1/);
});

test("concurrent subscription state change rejects the provider event without applying entitlement",async()=>{
 const db=dbMock({firstRows:[null,{id:"s1",status:"active"}],batchResults:[{meta:{changes:1}},{meta:{changes:0}},{meta:{changes:0}},{meta:{changes:0}}]});
 const out=await applyVerifiedSubscriptionEvent(db,event,150);
 assert.deepEqual(out,{applied:false,replayed:false,reason:"subscription_changed_concurrently"});
 assert.ok(db.calls.some(c=>c.kind==="run"&&c.sql.includes("status='rejected'")));
});

test("same provider event replay is detected before attempting a second batch",async()=>{
 const db=dbMock({firstRows:[{tenant_id:"tenant-1",payload_digest:"a".repeat(64),status:"applied"}]});
 const out=await applyVerifiedSubscriptionEvent(db,event,150);
 assert.deepEqual(out,{applied:true,replayed:true});
 assert.equal(db.calls.some(c=>c.kind==="batch"),false);
});

test("billing provider event history is tenant scoped, sanitized and cursor bounded",async()=>{
 const db=dbMock({allRows:[
  {id:"e1",provider:"stripe",provider_event_id:"evt_1",event_type:"invoice.paid",status:"applied",received_at:100,processed_at:101,rejection_code:null},
  {id:"e2",provider:"stripe",provider_event_id:"evt_2",event_type:"invoice.failed",status:"rejected",received_at:102,processed_at:103,rejection_code:"invalid_state"},
  {id:"e3",provider:"stripe",provider_event_id:"evt_3",event_type:"invoice.paid",status:"applied",received_at:104,processed_at:105,rejection_code:null},
 ]});
 const out=await listBillingProviderEvents(db,"tenant-1",{limit:2,status:"applied",type:"invoice.paid"});
 assert.equal(out.items.length,2);
 assert.equal(out.nextCursor,"e2");
 assert.equal(out.items[0].providerEventId,"evt_1");
 assert.equal(out.items[0].type,"invoice.paid");
 assert.equal(Object.hasOwn(out.items[0],"payloadDigest"),false);
 assert.equal(Object.hasOwn(out.items[0],"rawPayload"),false);
 assert.match(db.calls[0].sql,/WHERE tenant_id=\? AND status=\? AND event_type=\? ORDER BY received_at ASC,id ASC/);
 assert.deepEqual(db.calls[0].args,["tenant-1","applied","invoice.paid",3]);
});
test("billing event history rejects invalid filters and enforces billing read scope before DB",async()=>{
 const db=dbMock();
 await assert.rejects(()=>listBillingProviderEvents(db,"tenant-1",{status:"secret"}),/status is invalid/);
 await assert.rejects(()=>listBillingProviderEvents(db,"tenant-1",{type:"bad type"}),/type is invalid/);
 assert.equal(db.calls.length,0);
 const denied=await handleBillingReadRequest(new Request("https://hub/v1/billing/events"),db,{tenantId:"tenant-1",scopes:[]});
 assert.equal(denied.status,403);
 assert.equal(db.calls.length,0);
 const badParam=await handleBillingReadRequest(new Request("https://hub/v1/billing/events?rawPayload=1"),db,{tenantId:"tenant-1",scopes:["billing:read"]});
 assert.equal(badParam.status,400);
 assert.equal(db.calls.length,0);
});


test("billing event history rejects duplicate and empty query parameters before DB access",async()=>{
 const db=dbMock();
 const identity={tenantId:"tenant-1",scopes:["billing:read"]};
 for(const query of [
  "?limit=1&limit=2",
  "?status=applied&status=rejected",
  "?type=",
  "?after=x&after=y",
  "?unknown=1",
 ]) {
  const response=await handleBillingReadRequest(new Request("https://hub/v1/billing/events"+query),db,identity);
  assert.equal(response.status,400,query);
 }
 assert.equal(db.calls.length,0);
});

test("billing event history cursor is carried into the next filtered page",async()=>{
 const db=dbMock({firstRows:[{id:"evt-002",received_at:3}],allRows:[
  {id:"evt-001",provider:"stripe",provider_event_id:"evt_1",event_type:"invoice.paid",status:"applied",received_at:1,processed_at:2,rejection_code:null},
  {id:"evt-002",provider:"stripe",provider_event_id:"evt_2",event_type:"invoice.paid",status:"applied",received_at:3,processed_at:4,rejection_code:null},
  {id:"evt-003",provider:"stripe",provider_event_id:"evt_3",event_type:"invoice.paid",status:"applied",received_at:5,processed_at:6,rejection_code:null},
 ]});
 const first=await listBillingProviderEvents(db,"tenant-1",{limit:2,status:"applied",type:"invoice.paid"});
 assert.equal(first.nextCursor,"evt-002");
 await listBillingProviderEvents(db,"tenant-1",{limit:2,after:first.nextCursor,status:"applied",type:"invoice.paid"});
 const calls=db.calls.filter(c=>c.kind==="all");
 assert.deepEqual(calls[1].args,["tenant-1",3,3,"evt-002","applied","invoice.paid",3]);
 assert.ok(calls[1].sql.includes("WHERE tenant_id=? AND (received_at>? OR (received_at=? AND id>?)) AND status=? AND event_type=? ORDER BY received_at ASC,id ASC"));
});


test("invoice history rejects duplicate and empty query parameters before DB access",async()=>{
 const db=dbMock();
 const identity={tenantId:"tenant-1",scopes:["billing:read"]};
 for(const query of [
  "?limit=1&limit=2",
  "?after=inv-001&after=inv-002",
  "?after=",
  "?unknown=1",
 ]) {
  const response=await handleBillingReadRequest(new Request("https://hub/v1/billing/invoices"+query),db,identity);
  assert.equal(response.status,400,query);
 }
 assert.equal(db.calls.length,0);
});

test("invoice history accepts one bounded limit and one non-empty cursor",async()=>{
 const db=dbMock({allRows:[]});
 const response=await handleBillingReadRequest(
  new Request("https://hub/v1/billing/invoices?limit=25&after=inv-001"),
  db,
  {tenantId:"tenant-1",scopes:["billing:read"]},
 );
 assert.equal(response.status,200);
 assert.equal(db.calls.length,1);
 assert.deepEqual(db.calls[0].args,["tenant-1","inv-001",26]);
 assert.ok(db.calls[0].sql.includes("WHERE tenant_id=? AND id>?"));
});


test("invoice history rejects zero limit before DB access",async()=>{
 const db=dbMock();
 const response=await handleBillingReadRequest(
  new Request("https://hub/v1/billing/invoices?limit=0"),
  db,
  {tenantId:"tenant-1",scopes:["billing:read"]},
 );
 assert.equal(response.status,400);
 assert.equal(db.calls.length,0);
});

test("invoice history defaults to 50 rows and fetches one lookahead row",async()=>{
 const db=dbMock({allRows:[]});
 const response=await handleBillingReadRequest(
  new Request("https://hub/v1/billing/invoices"),
  db,
  {tenantId:"tenant-1",scopes:["billing:read"]},
 );
 assert.equal(response.status,200);
 assert.deepEqual(db.calls[0].args,["tenant-1","",51]);
});


test("billing provider event history resolves cursor under tenant and active filters, then uses stable received_at seek",async()=>{
 const db=dbMock({
  firstRows:[{id:"evt-cursor",received_at:200}],
  allRows:[{id:"evt-next",provider:"stripe",provider_event_id:"evt-next",event_type:"invoice.paid",status:"applied",received_at:200,processed_at:201}],
 });
 const out=await listBillingProviderEvents(db,"tenant-1",{limit:2,after:"evt-cursor",status:"applied",type:"invoice.paid"});
 assert.equal(out.items[0].id,"evt-next");
 assert.match(db.calls[0].sql,/WHERE tenant_id=\? AND id=\? AND status=\? AND event_type=\?/);
 assert.deepEqual(db.calls[0].args,["tenant-1","evt-cursor","applied","invoice.paid"]);
 assert.match(db.calls[1].sql,/received_at>\? OR \(received_at=\? AND id>\?\)/);
 assert.match(db.calls[1].sql,/ORDER BY received_at ASC,id ASC/);
 assert.deepEqual(db.calls[1].args,["tenant-1",200,200,"evt-cursor","applied","invoice.paid",3]);
});

test("billing provider event history rejects a cursor outside the selected tenant or filters before page query",async()=>{
 const db=dbMock();
 await assert.rejects(()=>listBillingProviderEvents(db,"tenant-1",{after:"foreign-event",status:"applied"}),/cursor is invalid/);
 assert.equal(db.calls.length,1);
 assert.match(db.calls[0].sql,/WHERE tenant_id=\? AND id=\? AND status=\?/);
});
