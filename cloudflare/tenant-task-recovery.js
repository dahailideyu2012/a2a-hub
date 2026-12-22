const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
function validate(tenantId,{now,limit,maxExecutionAttempts}){if(typeof tenantId!=="string"||!ID.test(tenantId))throw new TypeError("tenantId is invalid");if(!Number.isSafeInteger(now)||now<0)throw new RangeError("now is invalid");if(!Number.isInteger(limit)||limit<1||limit>100)throw new RangeError("limit must be between 1 and 100");if(!Number.isInteger(maxExecutionAttempts)||maxExecutionAttempts<1||maxExecutionAttempts>32)throw new RangeError("maxExecutionAttempts must be between 1 and 32");}
export async function recoverTenantExpiredTaskExecutions(db,tenantId,{now=Math.floor(Date.now()/1000),limit=50,maxExecutionAttempts=8}={}){
 validate(tenantId,{now,limit,maxExecutionAttempts});
 const expired=await db.prepare("UPDATE a2a_tasks SET status=CASE WHEN execution_attempts>=? THEN 'failed' ELSE 'submitted' END,error_json=json_object('code','task_execution_lease_expired','message','Task execution lease expired'),updated_at=?,completed_at=CASE WHEN execution_attempts>=? THEN ? ELSE NULL END,execution_lease_until=NULL,execution_lease_token=NULL WHERE tenant_id=? AND id IN (SELECT id FROM a2a_tasks WHERE tenant_id=? AND status='working' AND execution_lease_until<=? ORDER BY execution_lease_until,id LIMIT ?) RETURNING id,status,execution_attempts").bind(maxExecutionAttempts,now,maxExecutionAttempts,now,tenantId,tenantId,now,limit).all();
 const rows=expired.results||[];if(!rows.length)return {scanned:0,requeued:0,exhausted:0};
 const retryIds=rows.filter(r=>r.status==="submitted").map(r=>r.id);
 const exhaustedIds=rows.filter(r=>r.status==="failed").map(r=>r.id);
 const statements=[];
 if(retryIds.length){const marks=retryIds.map(()=>"?").join(",");statements.push(db.prepare("UPDATE task_outbox SET status='pending',attempts=0,next_attempt_at=?,lease_until=NULL,lease_token=NULL,last_error_code='task_execution_lease_expired',updated_at=? WHERE tenant_id=? AND task_id IN ("+marks+") AND status IN ('dispatched','dead')").bind(now,now,tenantId,...retryIds));}
 if(exhaustedIds.length){const marks=exhaustedIds.map(()=>"?").join(",");statements.push(db.prepare("UPDATE task_outbox SET status='dead',lease_until=NULL,lease_token=NULL,last_error_code='task_execution_attempts_exhausted',updated_at=? WHERE tenant_id=? AND task_id IN ("+marks+") AND status!='dead'").bind(now,tenantId,...exhaustedIds));}
 const out=statements.length?await db.batch(statements):[];let i=0;const requeued=retryIds.length?Number(out[i++]?.meta?.changes||0):0;const exhausted=exhaustedIds.length?Number(out[i]?.meta?.changes||0):0;
 return {scanned:rows.length,requeued,exhausted};
}
