import test from "node:test";
import assert from "node:assert/strict";
import { recordInvoiceReconciliation } from "./invoice-reconciliation-store.js";
const base = { tenantId:"tenant-1",provider:"stripe",providerInvoiceId:"in-1",idempotencyKey:"recon-1",expectedDigest:"a".repeat(64),providerDigest:"b".repeat(64),status:"matched",discrepancies:[],now:100 };
function db({ changes = 1, row = null } = {}) {
  const calls=[];
  return { calls, prepare(sql) { return { bind(...args) { return { run:async()=>{calls.push({sql,args});return {meta:{changes}};}, first:async()=>{calls.push({sql,args});return row||{expected_digest:base.expectedDigest,provider_digest:base.providerDigest,status:base.status,discrepancies_json:"[]",created_at:100};} }; } }; } };
}
test("persists tenant-scoped reconciliation evidence with a stable idempotency key",async()=>{
 const d=db();const result=await recordInvoiceReconciliation(d,base);
 assert.deepEqual(result,{created:true,replayed:false,status:"matched",createdAt:100});
 assert.match(d.calls[0].sql,/ON CONFLICT\(tenant_id,provider,provider_invoice_id,idempotency_key\) DO NOTHING/);
 assert.match(d.calls[1].sql,/tenant_id=\? AND provider=\? AND provider_invoice_id=\? AND idempotency_key=\?/);
});
test("treats exact replay as idempotent",async()=>{
 const result=await recordInvoiceReconciliation(db({changes:0}),base);
 assert.equal(result.replayed,true);
});
test("rejects idempotency-key reuse with different invoice content",async()=>{
 const conflict={expected_digest:"c".repeat(64),provider_digest:base.providerDigest,status:"matched",discrepancies_json:"[]",created_at:100};
 await assert.rejects(()=>recordInvoiceReconciliation(db({changes:0,row:conflict}),base),e=>e.code==="reconciliation_conflict");
});
test("rejects malformed identity, digest, status, and oversized discrepancies",async()=>{
 await assert.rejects(()=>recordInvoiceReconciliation(db(),{...base,tenantId:"../x"}),/tenantId/);
 await assert.rejects(()=>recordInvoiceReconciliation(db(),{...base,expectedDigest:"bad"}),/digest/);
 await assert.rejects(()=>recordInvoiceReconciliation(db(),{...base,status:"unknown"}),/status/);
 await assert.rejects(()=>recordInvoiceReconciliation(db(),{...base,discrepancies:Array(1001).fill({})}),/discrepancies/);
});
