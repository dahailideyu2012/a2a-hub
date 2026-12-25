import test from "node:test";
import assert from "node:assert/strict";
import { quoteUsageCharge, reconcileUsageCharge, aggregateUsageCharges } from "./usage-rating.js";
const input={tenantId:"tenant-a",eventId:"evt-1",currency:"USD",units:120,unitPriceMinor:25,includedUnits:20,discountBps:1000,taxBps:500};
test("rates usage with integer minor units and explicit included allowance",()=>{
 const q=quoteUsageCharge(input);
 assert.deepEqual([q.billableUnits,q.subtotalMinor,q.discountMinor,q.taxMinor,q.totalMinor],[100,2500,250,112,2362]);
});
test("reconciliation accepts exact quotes and rejects tenant, event or amount drift",()=>{
 const q=quoteUsageCharge(input);
 assert.equal(reconcileUsageCharge({expected:q,incoming:{...q}}).action,"accept");
 assert.deepEqual(reconcileUsageCharge({expected:q,incoming:{...q,totalMinor:q.totalMinor+1}}),{action:"reject",reason:"amount_mismatch"});
 assert.equal(reconcileUsageCharge({expected:q,incoming:{...q,tenantId:"tenant-b"}}).reason,"tenantId_mismatch");
});
test("aggregates only unique events in one currency",()=>{
 const a=quoteUsageCharge(input),b=quoteUsageCharge({...input,eventId:"evt-2",units:20});
 assert.deepEqual(aggregateUsageCharges([a,b]),{currency:"USD",events:2,units:140,totalMinor:2362});
 assert.throws(()=>aggregateUsageCharges([a,a]),/duplicate/);
 assert.throws(()=>aggregateUsageCharges([a,{...b,currency:"EUR"}]),/mixed currencies/);
});
test("rejects unsafe values, invalid currencies and overflow",()=>{
 assert.throws(()=>quoteUsageCharge({...input,currency:"usd"}),/currency/);
 assert.throws(()=>quoteUsageCharge({...input,units:-1}),/units/);
 assert.throws(()=>quoteUsageCharge({...input,units:Number.MAX_SAFE_INTEGER,unitPriceMinor:2}),/safe integer/);
});
