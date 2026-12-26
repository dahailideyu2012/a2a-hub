import test from "node:test";
import assert from "node:assert/strict";
import {recordMessageDeliveryReceipt,listMessageDeliveryReceipts} from "./message-delivery-receipt-store.js";
function db({changes=1,existing=null,rows=[]}={}) {
 const calls=[];
 return {calls,async batch(stmts){calls.push(...stmts.map(s=>({sql:s.sql,args:s.args})));return [{meta:{changes}},{meta:{changes:1}}];},
  prepare(sql){return {sql,bind(...args){return {sql,args,async first(){calls.push({sql,args});return existing;},async all(){calls.push({sql,args});return {results:rows};}};}};}
 };
}
const input={tenantId:"t1",messageId:"m1",receiptId:"r1",status:"delivered",payloadDigest:"a".repeat(64),occurredAt:10,now:11};
test("appends receipt and advances message projection in one D1 batch",async()=>{const d=db();assert.deepEqual(await recordMessageDeliveryReceipt(d,input),{status:"recorded",receiptId:"r1"});assert.equal(d.calls.length,2);assert.match(d.calls[0].sql,/ON CONFLICT/);assert.ok(d.calls[1].sql.includes("status IN ('accepted','queued')"));});
test("projection is fenced by the persisted receipt status",async()=>{const d=db();await recordMessageDeliveryReceipt(d,input);const project=d.calls[1];assert.ok(project.sql.includes("payload_digest=? AND status=?"));assert.equal(project.args.at(-1),input.status);});
test("classifies exact replay and receipt-ID payload conflict",async()=>{assert.equal((await recordMessageDeliveryReceipt(db({changes:0,existing:{message_id:"m1",status:"delivered",payload_digest:input.payloadDigest}}),input)).status,"replayed");assert.equal((await recordMessageDeliveryReceipt(db({changes:0,existing:{message_id:"m1",status:"failed",payload_digest:input.payloadDigest}}),input)).status,"receipt_conflict");});
test("rejects invalid and future receipts before persistence",async()=>{const d=db();await assert.rejects(()=>recordMessageDeliveryReceipt(d,{...input,payloadDigest:"bad"}));await assert.rejects(()=>recordMessageDeliveryReceipt(d,{...input,occurredAt:12}));assert.equal(d.calls.length,0);});
test("lists receipts by tenant and message with bounded cursor",async()=>{const d=db({rows:[{receipt_id:"r1",status:"delivered",payload_digest:input.payloadDigest,occurred_at:10,recorded_at:11}]});const r=await listMessageDeliveryReceipts(d,"t1","m1",{limit:1});assert.equal(r.items.length,1);assert.ok(d.calls[0].sql.includes("tenant_id=? AND message_id=?"));});
