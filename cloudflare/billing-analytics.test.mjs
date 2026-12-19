import test from "node:test";
import assert from "node:assert/strict";
import { getInvoiceCollectionDaily, getInvoicePaymentLatency, getInvoiceCollectionRate } from "./billing-analytics.js";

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
