import test from "node:test";
import assert from "node:assert/strict";
import {getSubscription,getBillingInvoice,listBillingInvoices,listBillingProviderEvents,applyVerifiedSubscriptionEvent,upsertInvoiceSnapshot,handleBillingReadRequest,getBillingInvoiceSummary,listBillingSubscriptions,getBillingSubscription,getBillingSubscriptionSummary} from "./subscription-billing.js";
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
 assert.ok(db.calls[0].sql.includes("WHERE tenant_id=? ORDER BY created_at DESC,id DESC LIMIT ?"));
 assert.deepEqual(db.calls[0].args,["tenant-1",11]);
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
 assert.match(db.calls[0].sql,/WHERE tenant_id=\? AND id>\? AND status=\? AND event_type=\?/);
 assert.deepEqual(db.calls[0].args,["tenant-1","","applied","invoice.paid",3]);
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
 const db=dbMock({allRows:[
  {id:"evt-001",provider:"stripe",provider_event_id:"evt_1",event_type:"invoice.paid",status:"applied",received_at:1,processed_at:2,rejection_code:null},
  {id:"evt-002",provider:"stripe",provider_event_id:"evt_2",event_type:"invoice.paid",status:"applied",received_at:3,processed_at:4,rejection_code:null},
  {id:"evt-003",provider:"stripe",provider_event_id:"evt_3",event_type:"invoice.paid",status:"applied",received_at:5,processed_at:6,rejection_code:null},
 ]});
 const first=await listBillingProviderEvents(db,"tenant-1",{limit:2,status:"applied",type:"invoice.paid"});
 assert.equal(first.nextCursor,"evt-002");
 await listBillingProviderEvents(db,"tenant-1",{limit:2,after:first.nextCursor,status:"applied",type:"invoice.paid"});
 const calls=db.calls.filter(c=>c.kind==="all");
 assert.deepEqual(calls[1].args,["tenant-1","evt-002","applied","invoice.paid",3]);
 assert.ok(calls[1].sql.includes("WHERE tenant_id=? AND id>? AND status=? AND event_type=?"));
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
 const db=dbMock({firstRows:[{id:"inv-001",created_at:10}],allRows:[]});
 const response=await handleBillingReadRequest(
  new Request("https://hub/v1/billing/invoices?limit=25&after=inv-001"),
  db,
  {tenantId:"tenant-1",scopes:["billing:read"]},
 );
 assert.equal(response.status,200);
 assert.equal(db.calls.length,2);
 assert.deepEqual(db.calls[0].args,["tenant-1","inv-001"]);
 assert.deepEqual(db.calls[1].args,["tenant-1",10,10,"inv-001",26]);
 assert.ok(db.calls[1].sql.includes("WHERE tenant_id=? AND (created_at<? OR (created_at=? AND id<?)) ORDER BY created_at DESC,id DESC"));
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
 assert.deepEqual(db.calls[0].args,["tenant-1",51]);
});


test("invoice history resolves a tenant-bound cursor and seeks stably by created_at plus id",async()=>{
 const db=dbMock({
  firstRows:[{id:"inv-cursor",created_at:20}],
  allRows:[{id:"inv-next",subscription_id:"sub-1",provider_invoice_id:"provider-2",status:"paid",currency:"USD",amount_due:200,amount_paid:200,created_at:20}],
 });
 const out=await listBillingInvoices(db,"tenant-1",{limit:2,after:"inv-cursor"});
 assert.equal(out.items[0].id,"inv-next");
 assert.match(db.calls[0].sql,/WHERE tenant_id=\? AND id=\?/);
 assert.deepEqual(db.calls[0].args,["tenant-1","inv-cursor"]);
 assert.match(db.calls[1].sql,/created_at<\? OR \(created_at=\? AND id<\?\)/);
 assert.match(db.calls[1].sql,/ORDER BY created_at DESC,id DESC/);
 assert.deepEqual(db.calls[1].args,["tenant-1",20,20,"inv-cursor",3]);
});

test("invoice history rejects a missing or cross-tenant cursor before page query",async()=>{
 const db=dbMock();
 await assert.rejects(()=>listBillingInvoices(db,"tenant-1",{after:"foreign-invoice"}),/cursor is invalid/);
 assert.equal(db.calls.length,1);
 assert.match(db.calls[0].sql,/WHERE tenant_id=\? AND id=\?/);
});


test("invoice detail lookup is tenant scoped and returns only safe invoice fields",async()=>{
 const db=dbMock({firstRows:[{id:"inv-1",subscription_id:"sub-1",provider_invoice_id:"pi-1",invoice_number:"INV-1",status:"paid",currency:"USD",amount_due:1200,amount_paid:1200,period_start:10,period_end:20,issued_at:11,paid_at:12,created_at:13}]});
 const invoice=await getBillingInvoice(db,"tenant-1","inv-1");
 assert.equal(invoice.id,"inv-1");
 assert.equal(invoice.amountDue,1200);
 assert.equal(invoice.amountPaid,1200);
 assert.match(db.calls[0].sql,/WHERE tenant_id=\? AND id=\? LIMIT 1/);
 assert.deepEqual(db.calls[0].args,["tenant-1","inv-1"]);
 assert.doesNotMatch(db.calls[0].sql,/payload|secret|token|key_hash/i);
 assert.equal(Object.hasOwn(invoice,"rawPayload"),false);
});

test("invoice detail endpoint returns 404 for missing or cross-tenant invoice IDs",async()=>{
 const db=dbMock({firstRows:[null]});
 const response=await handleBillingReadRequest(
  new Request("https://hub/v1/billing/invoices/inv-foreign"),
  db,{tenantId:"tenant-1",scopes:["billing:read"]},
 );
 assert.equal(response.status,404);
 assert.deepEqual(await response.json(),{error:"invoice_not_found"});
 assert.equal(db.calls.length,1);
 assert.deepEqual(db.calls[0].args,["tenant-1","inv-foreign"]);
});

test("invoice detail endpoint validates method, identifier and query before DB access",async()=>{
 const db=dbMock();
 const identity={tenantId:"tenant-1",scopes:["billing:read"]};
 const wrongMethod=await handleBillingReadRequest(new Request("https://hub/v1/billing/invoices/inv-1",{method:"POST"}),db,identity);
 assert.equal(wrongMethod.status,405);
 const invalid=await handleBillingReadRequest(new Request("https://hub/v1/billing/invoices/%2F"),db,identity);
 assert.equal(invalid.status,400);
 const query=await handleBillingReadRequest(new Request("https://hub/v1/billing/invoices/inv-1?expand=raw"),db,identity);
 assert.equal(query.status,400);
 assert.equal(db.calls.length,0);
});

test("invoice detail endpoint enforces billing:read before database access",async()=>{
 const db=dbMock();
 const response=await handleBillingReadRequest(
  new Request("https://hub/v1/billing/invoices/inv-1"),db,
  {tenantId:"tenant-1",scopes:["billing:write"]},
 );
 assert.equal(response.status,403);
 assert.equal(db.calls.length,0);
});


test("invoice history filters bind status, subscription and time window into both cursor and page SQL",async()=>{
 const db=dbMock({
  firstRows:[{id:"inv-cursor",created_at:200}],
  allRows:[{id:"inv-next",subscription_id:"sub-1",provider_invoice_id:"pi-next",status:"paid",currency:"USD",amount_due:100,amount_paid:100,created_at:150}],
 });
 const out=await listBillingInvoices(db,"tenant-1",{limit:10,after:"inv-cursor",status:"paid",subscriptionId:"sub-1",since:100,until:300});
 assert.equal(out.items[0].id,"inv-next");
 assert.ok(db.calls[0].sql.includes("tenant_id=? AND id=?"));
 assert.ok(db.calls[0].sql.includes("status=?"));
 assert.ok(db.calls[0].sql.includes("subscription_id=?"));
 assert.ok(db.calls[0].sql.includes("created_at>=?"));
 assert.ok(db.calls[0].sql.includes("created_at<?"));
 assert.deepEqual(db.calls[0].args,["tenant-1","inv-cursor","paid","paid","sub-1","sub-1","","",100,100,300,300]);
 assert.ok(db.calls[1].sql.includes("ORDER BY created_at DESC,id DESC"));
 assert.deepEqual(db.calls[1].args,["tenant-1","paid","paid","sub-1","sub-1","","",100,100,300,300,200,200,"inv-cursor",11]);
});

test("invoice history rejects cursors outside the current filter before page query",async()=>{
 const db=dbMock({firstRows:[null]});
 await assert.rejects(()=>listBillingInvoices(db,"tenant-1",{after:"inv-foreign",status:"paid"}),/cursor is invalid/);
 assert.equal(db.calls.length,1);
 assert.ok(db.calls[0].sql.includes("tenant_id=? AND id=?"));
 assert.ok(db.calls[0].sql.includes("status=?"));
});

test("invoice history validates status, subscription and time range before DB access",async()=>{
 const db=dbMock();
 await assert.rejects(()=>listBillingInvoices(db,"tenant-1",{status:"unknown"}),/status is invalid/);
 await assert.rejects(()=>listBillingInvoices(db,"tenant-1",{subscriptionId:"bad id"}),/subscriptionId is invalid/);
 await assert.rejects(()=>listBillingInvoices(db,"tenant-1",{since:100,until:100}),/time range is invalid/);
 await assert.rejects(()=>listBillingInvoices(db,"tenant-1",{since:1,until:40000000}),/366 days/);
 assert.equal(db.calls.length,0);
});

test("invoice history HTTP filters reject duplicates, empty and unknown parameters before DB",async()=>{
 const db=dbMock(),identity={tenantId:"tenant-1",scopes:["billing:read"]};
 for(const query of ["?status=paid&status=open","?subscriptionId=","?since=1&since=2","?unknown=1","?after="]){
  const response=await handleBillingReadRequest(new Request("https://hub/v1/billing/invoices"+query),db,identity);
  assert.equal(response.status,400,query);
 }
 assert.equal(db.calls.length,0);
});

test("invoice history HTTP route accepts status, subscription and numeric time filters",async()=>{
 const db=dbMock({allRows:[]});
 const response=await handleBillingReadRequest(
  new Request("https://hub/v1/billing/invoices?status=paid&subscriptionId=sub-1&since=100&until=200&limit=25"),
  db,{tenantId:"tenant-1",scopes:["billing:read"]},
 );
 assert.equal(response.status,200);
 assert.deepEqual(db.calls[0].args,["tenant-1","paid","paid","sub-1","sub-1","","",100,100,200,200,26]);
});

test("invoice summary groups tenant-scoped totals by currency and status without cross-currency sums",async()=>{
 const db=dbMock({allRows:[
  {currency:"EUR",status:"paid",invoice_count:2,amount_due:300,amount_paid:300},
  {currency:"USD",status:"open",invoice_count:3,amount_due:900,amount_paid:200},
 ]});
 const out=await getBillingInvoiceSummary(db,"tenant-1");
 assert.deepEqual(out.groups,[
  {currency:"EUR",status:"paid",invoiceCount:2,amountDue:300,amountPaid:300},
  {currency:"USD",status:"open",invoiceCount:3,amountDue:900,amountPaid:200},
 ]);
 assert.match(db.calls[0].sql,/WHERE tenant_id=\?/);
 assert.match(db.calls[0].sql,/GROUP BY currency,status ORDER BY currency ASC,status ASC/);
 assert.deepEqual(db.calls[0].args,["tenant-1"]);
 assert.doesNotMatch(JSON.stringify(out),/providerInvoiceId|payload|secret|key_hash/i);
});
test("invoice summary route enforces billing:read before DB and rejects query parameters",async()=>{
 const deniedDb=dbMock();
 const denied=await handleBillingReadRequest(new Request("https://hub/v1/billing/invoices/summary"),deniedDb,{tenantId:"tenant-1",scopes:[]});
 assert.equal(denied.status,403);
 assert.equal(deniedDb.calls.length,0);
 const invalidDb=dbMock();
 const invalid=await handleBillingReadRequest(new Request("https://hub/v1/billing/invoices/summary?currency=USD"),invalidDb,{tenantId:"tenant-1",scopes:["billing:read"]});
 assert.equal(invalid.status,400);
 assert.equal(invalidDb.calls.length,0);
 const okDb=dbMock({allRows:[]});
 const ok=await handleBillingReadRequest(new Request("https://hub/v1/billing/invoices/summary"),okDb,{tenantId:"tenant-1",scopes:["billing:read"]});
 assert.equal(ok.status,200);
 assert.deepEqual(await ok.json(),{groups:[]});
});


test("subscription inventory is tenant scoped, filter bound and stably paginated", async () => {
 const db=dbMock({
  firstRows:[{id:"sub-cursor",created_at:200}],
  allRows:[{id:"sub-next",plan_code:"pro",status:"active",provider:"stripe",provider_subscription_id:"provider-sub-2",current_period_start:100,current_period_end:200,cancel_at_period_end:0,canceled_at:null,created_at:150,updated_at:160,included_units:100000}],
 });
 const out=await listBillingSubscriptions(db,"tenant-1",{limit:2,after:"sub-cursor",status:"active",planCode:"pro",provider:"stripe",since:100,until:300});
 assert.equal(out.items[0].id,"sub-next");
 assert.equal(out.items[0].includedUnits,100000);
 assert.ok(db.calls[0].sql.includes("s.tenant_id=?"));
 assert.ok(db.calls[0].sql.includes("s.status=?"));
 assert.ok(db.calls[0].sql.includes("s.plan_code=?"));
 assert.ok(db.calls[0].sql.includes("s.provider=?"));
 assert.deepEqual(db.calls[0].args,["tenant-1","active","active","pro","pro","stripe","stripe",100,100,300,300,null,null,null,null,null,null,null,null,null,null,null,null,null,null,"sub-cursor"]);
 assert.ok(db.calls[1].sql.includes("ORDER BY s.created_at DESC,s.id DESC"));
 assert.deepEqual(db.calls[1].args,["tenant-1","active","active","pro","pro","stripe","stripe",100,100,300,300,null,null,null,null,null,null,null,null,null,null,null,null,null,null,200,200,"sub-cursor",3]);
});

test("subscription inventory validates filters and cursor before page query", async () => {
 const db=dbMock();
 await assert.rejects(()=>listBillingSubscriptions(db,"tenant-1",{status:"unknown"}),/status is invalid/);
 await assert.rejects(()=>listBillingSubscriptions(db,"tenant-1",{since:1,until:40000000}),/366 days/);
 await assert.rejects(()=>listBillingSubscriptions(db,"tenant-1",{after:"foreign"}),/cursor is invalid/);
 assert.equal(db.calls.length,1);
});

test("subscription detail lookup is tenant scoped and excludes webhook payload material", async () => {
 const db=dbMock({firstRows:[{id:"sub-1",plan_code:"pro",status:"active",provider:"stripe",provider_subscription_id:"ps_1",current_period_start:10,current_period_end:20,cancel_at_period_end:1,canceled_at:null,created_at:1,updated_at:2,included_units:100000}]});
 const out=await getBillingSubscription(db,"tenant-1","sub-1");
 assert.equal(out.cancelAtPeriodEnd,true);
 assert.equal(out.providerSubscriptionId,"ps_1");
 assert.ok(db.calls[0].sql.includes("WHERE s.tenant_id=? AND s.id=?"));
 assert.deepEqual(db.calls[0].args,["tenant-1","sub-1"]);
 assert.doesNotMatch(db.calls[0].sql,/payload|secret|token|key_hash/i);
});

test("subscription summary aggregates only tenant counts by status and plan", async () => {
 const db=dbMock({allRows:[{status:"active",plan_code:"pro",subscription_count:2,scheduled_to_cancel_count:1}]});
 const out=await getBillingSubscriptionSummary(db,"tenant-1");
 assert.deepEqual(out.groups,[{status:"active",plan:"pro",subscriptionCount:2,scheduledToCancelCount:1}]);
 assert.ok(db.calls[0].sql.includes("WHERE tenant_id=? AND (?='' OR status=?) AND (?='' OR plan_code=?) AND (?='' OR provider=?) AND (? IS NULL OR cancel_at_period_end=?) GROUP BY status,plan_code"));
 assert.deepEqual(db.calls[0].args,["tenant-1","","","","","","",null,null]);
});

test("subscription collection, detail and summary HTTP endpoints enforce billing:read and validate query before DB", async () => {
 const db=dbMock();
 const identity={tenantId:"tenant-1",scopes:["billing:read"]};
 const invalid=await handleBillingReadRequest(new Request("https://hub/v1/billing/subscriptions?status=active&status=paid"),db,identity);
 assert.equal(invalid.status,400);
 const detail=await handleBillingReadRequest(new Request("https://hub/v1/billing/subscriptions/sub-1"),db,identity);
 assert.equal(detail.status,404);
 assert.equal((await detail.json()).error,"subscription_not_found");
 const summary=await handleBillingReadRequest(new Request("https://hub/v1/billing/subscriptions/summary"),db,identity);
 assert.equal(summary.status,200);
 const deniedDb=dbMock();
 const denied=await handleBillingReadRequest(new Request("https://hub/v1/billing/subscriptions"),deniedDb,{tenantId:"tenant-1",scopes:[]});
 assert.equal(denied.status,403);
 assert.equal(deniedDb.calls.length,0);
});

 
test("invoice provider filter is tenant scoped and fenced into cursor and page SQL",async()=>{
 const db=dbMock({firstRows:[{id:"i-cursor",created_at:200}],allRows:[{id:"i-next",subscription_id:"sub-1",provider_invoice_id:"in-2",status:"paid",currency:"USD",amount_due:100,amount_paid:100,created_at:150}]});
 const out=await listBillingInvoices(db,"tenant-1",{limit:2,after:"i-cursor",status:"paid",subscriptionId:"sub-1",provider:"stripe",since:100,until:300});
 assert.equal(out.items[0].id,"i-next");
 assert.match(db.calls[0].sql,/tenant_id=\? AND id=\?/);
 assert.match(db.calls[0].sql,/provider=\?/);
 assert.deepEqual(db.calls[0].args,["tenant-1","i-cursor","paid","paid","sub-1","sub-1","stripe","stripe",100,100,300,300]);
 assert.match(db.calls[1].sql,/provider=\?/);
 assert.match(db.calls[1].sql,/ORDER BY created_at DESC,id DESC/);
 assert.deepEqual(db.calls[1].args,["tenant-1","paid","paid","sub-1","sub-1","stripe","stripe",100,100,300,300,200,200,"i-cursor",3]);
});

test("invoice provider filter is accepted by HTTP route and unknown/empty values fail before DB",async()=>{
 const identity={tenantId:"tenant-1",scopes:["billing:read"]};
 const db=dbMock({allRows:[]});
 const ok=await handleBillingReadRequest(new Request("https://hub/v1/billing/invoices?provider=stripe"),db,identity);
 assert.equal(ok.status,200);
 assert.deepEqual(db.calls[0].args,["tenant-1","","","","","stripe","stripe",null,null,null,null,51]);
 const emptyDb=dbMock();
 const empty=await handleBillingReadRequest(new Request("https://hub/v1/billing/invoices?provider="),emptyDb,identity);
 assert.equal(empty.status,400);assert.equal(emptyDb.calls.length,0);
 const unknownDb=dbMock();
 const unknown=await handleBillingReadRequest(new Request("https://hub/v1/billing/invoices?provider=stripe&debug=1"),unknownDb,identity);
 assert.equal(unknown.status,400);assert.equal(unknownDb.calls.length,0);
});


test("subscription inventory fences cancelAtPeriodEnd into cursor and page SQL", async () => {
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {
  async first(){calls.push({kind:"first",sql,args});return {id:"sub-cursor",created_at:90};},
  async all(){calls.push({kind:"all",sql,args});return {results:[{id:"sub-1",plan_code:"pro",status:"active",provider:"stripe",provider_subscription_id:"ps-1",current_period_start:1,current_period_end:2,cancel_at_period_end:1,canceled_at:null,created_at:100,updated_at:120,included_units:100000}]};},
 };}};}};
 const result=await listBillingSubscriptions(db,"tenant-1",{cancelAtPeriodEnd:true,after:"sub-cursor"});
 assert.equal(result.items.length,1);assert.equal(calls.length,2);
 for(const call of calls){assert.match(call.sql,/cancel_at_period_end=\?/);assert.ok(call.args.includes(1));}
});

test("subscription cancellation filter HTTP accepts booleans and rejects invalid values before DB", async () => {
 const identity={tenantId:"tenant-1",scopes:["billing:read"]};
 const db=dbMock({allRows:[]});
 const ok=await handleBillingReadRequest(new Request("https://hub/v1/billing/subscriptions?cancelAtPeriodEnd=true"),db,identity);
 assert.equal(ok.status,200);assert.ok(db.calls[0].sql.includes("cancel_at_period_end=?"));assert.ok(db.calls[0].args.includes(1));
 for(const query of ["cancelAtPeriodEnd=yes","cancelAtPeriodEnd=","cancelAtPeriodEnd=true&cancelAtPeriodEnd=false"]){
  const invalidDb=dbMock();const response=await handleBillingReadRequest(new Request("https://hub/v1/billing/subscriptions?"+query),invalidDb,identity);
  assert.equal(response.status,400,query);assert.equal(invalidDb.calls.length,0,query);
 }
});


test("subscription summary applies status, plan, provider and cancellation filters", async () => {
 const db=dbMock({allRows:[{status:"active",plan_code:"pro",subscription_count:2,scheduled_to_cancel_count:1}]});
 const out=await getBillingSubscriptionSummary(db,"tenant-1",{status:"active",planCode:"pro",provider:"stripe",cancelAtPeriodEnd:true});
 assert.deepEqual(out.groups,[{status:"active",plan:"pro",subscriptionCount:2,scheduledToCancelCount:1}]);
 assert.match(db.calls[0].sql,/tenant_id=\?/);
 assert.match(db.calls[0].sql,/status=\?/);
 assert.match(db.calls[0].sql,/plan_code=\?/);
 assert.match(db.calls[0].sql,/provider=\?/);
 assert.match(db.calls[0].sql,/cancel_at_period_end=\?/);
 assert.deepEqual(db.calls[0].args,["tenant-1","active","active","pro","pro","stripe","stripe",1,1]);
});

test("subscription summary HTTP filters validate before DB and retain billing scope-first", async () => {
 const identity={tenantId:"tenant-1",scopes:["billing:read"]};
 const db=dbMock({allRows:[]});
 const ok=await handleBillingReadRequest(new Request("https://hub/v1/billing/subscriptions/summary?status=active&planCode=pro&provider=stripe&cancelAtPeriodEnd=false"),db,identity);
 assert.equal(ok.status,200);
 assert.deepEqual(db.calls[0].args,["tenant-1","active","active","pro","pro","stripe","stripe",0,0]);
 for(const query of ["status=bogus","cancelAtPeriodEnd=yes","provider=","status=active&status=paid","unknown=1"]){
  const invalidDb=dbMock();
  const response=await handleBillingReadRequest(new Request("https://hub/v1/billing/subscriptions/summary?"+query),invalidDb,identity);
  assert.equal(response.status,400,query);
  assert.equal(invalidDb.calls.length,0,query);
 }
 const deniedDb=dbMock();
 const denied=await handleBillingReadRequest(new Request("https://hub/v1/billing/subscriptions/summary?status=active"),deniedDb,{tenantId:"tenant-1",scopes:[]});
 assert.equal(denied.status,403);
 assert.equal(deniedDb.calls.length,0);
});


test("subscription period-end filters are tenant-scoped and fenced into cursor and page SQL", async () => {
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {
  async first(){calls.push({kind:"first",sql,args});return {id:"sub-cursor",created_at:90};},
  async all(){calls.push({kind:"all",sql,args});return {results:[{id:"sub-next",plan_code:"pro",status:"active",provider:"stripe",provider_subscription_id:"ps-next",current_period_start:1,current_period_end:160,cancel_at_period_end:0,canceled_at:null,created_at:100,updated_at:120,included_units:100000}]};},
 };}};}};
 const out=await listBillingSubscriptions(db,"tenant-1",{after:"sub-cursor",periodEndsSince:100,periodEndsUntil:200});
 assert.equal(out.items.length,1);assert.equal(calls.length,2);
 for(const call of calls){assert.match(call.sql,/s\.tenant_id=\?/);assert.match(call.sql,/s\.current_period_end>=\?/);assert.match(call.sql,/s\.current_period_end<\?/);}
 assert.deepEqual(calls[0].args,["tenant-1","","","","","","",null,null,null,null,null,null,100,100,200,200,null,null,null,null,null,null,null,null,"sub-cursor"]);
 assert.deepEqual(calls[1].args,["tenant-1","","","","","","",null,null,null,null,null,null,100,100,200,200,null,null,null,null,null,null,null,null,90,90,"sub-cursor",51]);
});

test("subscription period-end HTTP filters reject malformed windows before DB", async () => {
 const identity={tenantId:"tenant-1",scopes:["billing:read"]};
 for(const query of ["periodEndsSince=nope","periodEndsUntil=-1","periodEndsSince=200&periodEndsUntil=100","periodEndsSince=1&periodEndsSince=2","periodEndsSince="]){
  const db=dbMock();const response=await handleBillingReadRequest(new Request("https://hub/v1/billing/subscriptions?"+query),db,identity);
  assert.equal(response.status,400,query);assert.equal(db.calls.length,0,query);
 }
});


test("subscription cancellation-time filters are tenant-scoped and fenced into cursor and page SQL", async () => {
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {
  async first(){calls.push({kind:"first",sql,args});return {id:"sub-cursor",created_at:90};},
  async all(){calls.push({kind:"all",sql,args});return {results:[{id:"sub-next",plan_code:"pro",status:"canceled",provider:"stripe",provider_subscription_id:"ps-next",current_period_start:1,current_period_end:160,cancel_at_period_end:0,canceled_at:150,created_at:100,updated_at:160,included_units:100000}]};},
 };}};}};
 const out=await listBillingSubscriptions(db,"tenant-1",{after:"sub-cursor",canceledSince:100,canceledUntil:200});
 assert.equal(out.items.length,1);assert.equal(calls.length,2);
 for(const call of calls){assert.match(call.sql,/s\.tenant_id=\?/);assert.match(call.sql,/s\.canceled_at>=\?/);assert.match(call.sql,/s\.canceled_at<\?/);}
 assert.deepEqual(calls[0].args.slice(-9),[100,100,200,200,null,null,null,null,"sub-cursor"]);
 assert.deepEqual(calls[1].args.slice(-8),[null,null,null,null,90,90,"sub-cursor",51]);
});

test("subscription cancellation-time HTTP filters reject invalid ranges before DB", async () => {
 const identity={tenantId:"tenant-1",scopes:["billing:read"]};
 for(const query of ["canceledSince=nope","canceledUntil=-1","canceledSince=200&canceledUntil=100","canceledSince=1&canceledSince=2","canceledSince="]){
  const db=dbMock();const response=await handleBillingReadRequest(new Request("https://hub/v1/billing/subscriptions?"+query),db,identity);
  assert.equal(response.status,400,query);assert.equal(db.calls.length,0,query);
 }
});


test("subscription update-time filters are tenant-scoped and fenced into cursor and page SQL", async () => {
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {
  async first(){calls.push({kind:"first",sql,args});return {id:"sub-cursor",created_at:90};},
  async all(){calls.push({kind:"all",sql,args});return {results:[{id:"sub-next",plan_code:"pro",status:"active",provider:"stripe",provider_subscription_id:"ps-next",current_period_start:1,current_period_end:160,cancel_at_period_end:0,canceled_at:null,created_at:100,updated_at:150,included_units:100000}]};},
 };}};}};
 const out=await listBillingSubscriptions(db,"tenant-1",{after:"sub-cursor",updatedSince:100,updatedUntil:200});
 assert.equal(out.items.length,1);assert.equal(calls.length,2);
 for(const call of calls){assert.ok(call.sql.includes("s.tenant_id=?"));assert.ok(call.sql.includes("s.updated_at>=?"));assert.ok(call.sql.includes("s.updated_at<?"));}
 assert.deepEqual(calls[0].args.slice(-5),[100,100,200,200,"sub-cursor"]);
 assert.deepEqual(calls[1].args.slice(-8),[100,100,200,200,90,90,"sub-cursor",51]);
});

test("subscription update-time HTTP filters reject malformed ranges before DB", async () => {
 const identity={tenantId:"tenant-1",scopes:["billing:read"]};
 const db=dbMock({allRows:[]});
 const ok=await handleBillingReadRequest(new Request("https://hub/v1/billing/subscriptions?updatedSince=100&updatedUntil=200"),db,identity);
 assert.equal(ok.status,200);assert.ok(db.calls[0].sql.includes("s.updated_at>=?"));assert.ok(db.calls[0].sql.includes("s.updated_at<?"));
 for(const query of ["updatedSince=nope","updatedUntil=-1","updatedSince=200&updatedUntil=100","updatedSince=1&updatedSince=2","updatedSince="]){
  const invalid=dbMock();const response=await handleBillingReadRequest(new Request("https://hub/v1/billing/subscriptions?"+query),invalid,identity);
  assert.equal(response.status,400,query);assert.equal(invalid.calls.length,0,query);
 }
});
