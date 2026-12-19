import test from "node:test";
import assert from "node:assert/strict";
import { getInvoiceCollectionDaily, getInvoicePaymentLatency, getInvoiceCollectionRate, getInvoiceIssuedDaily, getInvoiceOutstandingDaily, getInvoicePaymentLatencyDaily } from "./billing-analytics.js";

function dbMock(rows=[]) {
  const calls=[];
  return {calls,prepare(sql){return {bind(...args){return {sql,args,async all(){calls.push({sql,args});return {results:rows};}};}};}};
}

test("invoice collection daily groups paid minor-unit totals by UTC day, currency and provider",async()=>{
  const db=dbMock([{day:"2026-12-18",currency:"USD",provider:"stripe",invoice_count:2,amount_paid:4500}]);
  const result=await getInvoiceCollectionDaily(db,"tenant-1",{since:100,until:200,provider:"stripe"});
  assert.deepEqual(result.groups,[{day:"2026-12-18",currency:"USD",provider:"stripe",invoiceCount:2,amountPaid:4500}]);
  assert.deepEqual(db.calls[0].args,["tenant-1",100,200,"stripe","stripe"]);
  assert.match(db.calls[0].sql,/tenant_id=\?/);
});

test("invoice payment latency excludes negative and missing issue timestamps",async()=>{
  const db=dbMock([{currency:"USD",provider:"stripe",invoice_count:3,average_seconds:120,minimum_seconds:30,maximum_seconds:300}]);
  const result=await getInvoicePaymentLatency(db,"tenant-1",{since:100,until:200});
  assert.equal(result.groups[0].averageSeconds,120);
  assert.match(db.calls[0].sql,/paid_at>=issued_at/);
  assert.deepEqual(db.calls[0].args,["tenant-1",100,200,"",""]);
});

test("invoice collection rate returns integer minor units and basis points",async()=>{
  const db=dbMock([{currency:"USD",provider:"stripe",invoice_count:4,paid_count:3,open_count:1,amount_due:10000,amount_paid:7500}]);
  const result=await getInvoiceCollectionRate(db,"tenant-1",{since:100,until:200});
  assert.deepEqual(result.groups[0],{currency:"USD",provider:"stripe",invoiceCount:4,paidCount:3,openCount:1,amountDue:10000,amountPaid:7500,outstandingAmount:2500,collectionRateBps:7500});
});

test("invoice analytics reject invalid ranges and providers before querying",async()=>{
  const db=dbMock();
  await assert.rejects(()=>getInvoiceCollectionDaily(db,"tenant-1",{since:200,until:100}),/time range/);
  await assert.rejects(()=>getInvoicePaymentLatency(db,"tenant-1",{since:0,until:367*86400}),/366 days/);
  await assert.rejects(()=>getInvoiceCollectionRate(db,"tenant-1",{since:0,until:100,provider:"bad provider"}),/provider/);
  assert.equal(db.calls.length,0);
});


test("subscription renewal horizon groups tenant subscriptions by bounded period-end buckets", async () => {
  const { getSubscriptionRenewalHorizon } = await import("./billing-analytics.js");
  const asOf = 1_800_000_000;
  const db = dbMock([{ renewal_horizon: "within_7_days", plan_code: "pro", status: "active", subscription_count: 2 }]);
  const result = await getSubscriptionRenewalHorizon(db, "tenant-1", asOf);
  assert.deepEqual(result.groups, [{ renewalHorizon: "within_7_days", planCode: "pro", status: "active", subscriptionCount: 2 }]);
  assert.deepEqual(db.calls[0].args, [asOf, asOf + 7 * 86400, asOf + 30 * 86400, asOf + 90 * 86400, "tenant-1"]);
  assert.match(db.calls[0].sql, /WHERE tenant_id=\? AND status IN \('active','trialing','past_due'\)/);
  assert.match(db.calls[0].sql, /current_period_end IS NULL/);
});

test("subscription creation daily is tenant-fenced and validates the 366-day window", async () => {
  const { getSubscriptionCreatedDaily } = await import("./billing-analytics.js");
  const db = dbMock([{ day: "2026-12-19", plan_code: "pro", status: "active", subscription_count: 2 }]);
  const result = await getSubscriptionCreatedDaily(db, "tenant-1", { since: 100, until: 200 });
  assert.equal(result.days[0].subscriptionCount, 2);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 200]);
  assert.match(db.calls[0].sql, /GROUP BY day,plan_code,status/);
  const bad = dbMock();
  await assert.rejects(() => getSubscriptionCreatedDaily(bad, "tenant-1", { since: 0, until: 366 * 86400 + 1 }), /366 days/);
  assert.equal(bad.calls.length, 0);
});

test("provider failure daily returns aggregate rejected counts without event identifiers or payload fields", async () => {
  const { getBillingProviderFailureDaily } = await import("./billing-analytics.js");
  const db = dbMock([{ day: "2026-12-19", provider: "stripe", event_type: "invoice.payment_failed", rejected_count: 3 }]);
  const result = await getBillingProviderFailureDaily(db, "tenant-1", { since: 100, until: 200 });
  assert.equal(result.days[0].rejectedCount, 3);
  assert.deepEqual(db.calls[0].args, ["tenant-1", 100, 200]);
  assert.match(db.calls[0].sql, /status='rejected'/);
  assert.match(db.calls[0].sql, /WHERE tenant_id=\?/);
  assert.doesNotMatch(db.calls[0].sql, /payload_digest|provider_event_id|rejection_code/i);
});


test("invoice issued daily groups counts and integer minor-unit due totals by UTC issue day",async()=>{
 const db=dbMock([{day:"2026-12-19",status:"open",currency:"USD",provider:"stripe",invoice_count:2,amount_due:5000}]);
 const r=await getInvoiceIssuedDaily(db,"tenant-1",{since:100,until:200});
 assert.deepEqual(r.days,[{day:"2026-12-19",status:"open",currency:"USD",provider:"stripe",invoiceCount:2,amountDue:5000}]);
 assert.deepEqual(db.calls[0].args,["tenant-1",100,200]);assert.match(db.calls[0].sql,/issued_at IS NOT NULL AND issued_at>=\? AND issued_at</);
 assert.match(db.calls[0].sql,/GROUP BY day,status,currency,provider/);
});

test("invoice outstanding daily includes only open positive balances and preserves minor units",async()=>{
 const db=dbMock([{day:"2026-12-19",currency:"USD",provider:"stripe",invoice_count:1,outstanding_amount:2500}]);
 const r=await getInvoiceOutstandingDaily(db,"tenant-1",{since:100,until:200});
 assert.deepEqual(r.days,[{day:"2026-12-19",currency:"USD",provider:"stripe",invoiceCount:1,outstandingAmount:2500}]);
 assert.deepEqual(db.calls[0].args,["tenant-1",100,200]);assert.match(db.calls[0].sql,/status='open'/);
 assert.match(db.calls[0].sql,/amount_due>amount_paid/);assert.match(db.calls[0].sql,/SUM\(amount_due-amount_paid\)/);
});

test("invoice payment latency daily groups paid UTC day and excludes invalid durations",async()=>{
 const db=dbMock([{day:"2026-12-20",currency:"USD",provider:"stripe",invoice_count:2,average_seconds:120,minimum_seconds:30,maximum_seconds:210}]);
 const r=await getInvoicePaymentLatencyDaily(db,"tenant-1",{since:100,until:200});
 assert.equal(r.days[0].averageSeconds,120);assert.deepEqual(db.calls[0].args,["tenant-1",100,200]);
 assert.match(db.calls[0].sql,/paid_at>=issued_at/);assert.match(db.calls[0].sql,/paid_at>=\? AND paid_at</);
 const bad=dbMock();await assert.rejects(()=>getInvoicePaymentLatencyDaily(bad,"tenant-1",{since:0,until:367*86400}),/366 days/);assert.equal(bad.calls.length,0);
});
