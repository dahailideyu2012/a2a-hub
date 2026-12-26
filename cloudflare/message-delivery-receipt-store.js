const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;const DIGEST=/^[0-9a-f]{64}$/;const STATUSES=new Set(["accepted","delivered","failed","read"]);
function time(v,n){if(!Number.isSafeInteger(v)||v<0)throw new TypeError(n+" is invalid");}
export async function recordMessageDeliveryReceipt(db,input){
 if(!input||typeof input!=="object")throw new TypeError("receipt is required");
 for(const k of ["tenantId","messageId","receiptId"])if(typeof input[k]!=="string"||!ID.test(input[k]))throw new TypeError(k+" is invalid");
 if(!STATUSES.has(input.status))throw new TypeError("status is invalid");if(typeof input.payloadDigest!=="string"||!DIGEST.test(input.payloadDigest))throw new TypeError("payloadDigest is invalid");
 time(input.occurredAt,"occurredAt");time(input.now,"now");if(input.occurredAt>input.now)throw new RangeError("receipt cannot be from the future");
 const id=crypto.randomUUID();
 const insert=db.prepare("INSERT INTO message_delivery_receipts(id,tenant_id,message_id,receipt_id,status,payload_digest,occurred_at,recorded_at) SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM messages WHERE tenant_id=? AND id=?) ON CONFLICT(tenant_id,receipt_id) DO NOTHING RETURNING receipt_id").bind(id,input.tenantId,input.messageId,input.receiptId,input.status,input.payloadDigest,input.occurredAt,input.now,input.tenantId,input.messageId);
 // A conflicting receipt must never advance the message projection. Match the persisted
 // receipt status as well as its identity and digest before applying the projection.
 const project=db.prepare("UPDATE messages SET status=CASE WHEN ?='delivered' AND status IN ('accepted','queued') THEN 'delivered' WHEN ?='failed' AND status IN ('accepted','queued') THEN 'failed' ELSE status END,updated_at=MAX(updated_at,?) WHERE tenant_id=? AND id=? AND EXISTS(SELECT 1 FROM message_delivery_receipts WHERE tenant_id=? AND message_id=? AND receipt_id=? AND payload_digest=? AND status=?)").bind(input.status,input.status,input.now,input.tenantId,input.messageId,input.tenantId,input.messageId,input.receiptId,input.payloadDigest,input.status);
 const results=await db.batch([insert,project]);
 if(Number(results?.[0]?.meta?.changes||0)===1)return {status:"recorded",receiptId:input.receiptId};
 const existing=await db.prepare("SELECT message_id,status,payload_digest FROM message_delivery_receipts WHERE tenant_id=? AND receipt_id=? LIMIT 1").bind(input.tenantId,input.receiptId).first();
 if(existing)return existing.message_id===input.messageId&&existing.status===input.status&&existing.payload_digest===input.payloadDigest?{status:"replayed",receiptId:input.receiptId}:{status:"receipt_conflict"};
 return {status:"message_not_found"};
}
export async function listMessageDeliveryReceipts(db,tenantId,messageId,{limit=50,after=""}={}){
 for(const [v,n] of [[tenantId,"tenantId"],[messageId,"messageId"]])if(typeof v!=="string"||!ID.test(v))throw new TypeError(n+" is invalid");
 if(!Number.isInteger(limit)||limit<1||limit>100)throw new RangeError("limit must be 1-100");if(after&&!ID.test(after))throw new TypeError("cursor is invalid");
 const result=await db.prepare("SELECT receipt_id,status,payload_digest,occurred_at,recorded_at FROM message_delivery_receipts WHERE tenant_id=? AND message_id=? AND receipt_id>? ORDER BY receipt_id LIMIT ?").bind(tenantId,messageId,after,limit+1).all();
 const rows=result.results||[];return {items:rows.slice(0,limit).map(r=>({receiptId:r.receipt_id,status:r.status,payloadDigest:r.payload_digest,occurredAt:r.occurred_at,recordedAt:r.recorded_at})),nextCursor:rows.length>limit?rows[limit-1].receipt_id:null};
}
