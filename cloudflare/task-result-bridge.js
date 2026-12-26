const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export const COMPLETE_TASK_SQL = "UPDATE a2a_tasks SET status='completed',result_json=?,error_json=NULL,updated_at=?,completed_at=?,execution_lease_until=NULL,execution_lease_token=NULL,execution_lease_max_until=NULL WHERE tenant_id=? AND id=? AND status='working' AND execution_lease_token=? AND execution_lease_generation=? AND execution_lease_until>? AND EXISTS(SELECT 1 FROM usage_events WHERE tenant_id=? AND request_id=? AND event_type='agent.execution' AND agent_id IS ?)";
export const INSERT_TASK_RESULT_MESSAGE_SQL = "INSERT INTO messages(id,tenant_id,conversation_id,sender_agent_id,recipient_agent_id,idempotency_key,payload_json,status,created_at,updated_at) SELECT ?,t.tenant_id,t.context_id,t.target_agent_id,t.initiator_agent_id,?,?,'queued',?,? FROM a2a_tasks t WHERE t.tenant_id=? AND t.id=? AND t.status='completed' AND t.result_json=? AND EXISTS(SELECT 1 FROM usage_events WHERE tenant_id=t.tenant_id AND request_id=? AND event_type='agent.execution' AND agent_id=t.target_agent_id) ON CONFLICT(tenant_id,idempotency_key) DO NOTHING";
export const INSERT_TASK_RESULT_OUTBOX_SQL = "INSERT INTO delivery_outbox(id,tenant_id,message_id,payload_json,status,attempts,next_attempt_at,created_at,updated_at) SELECT ?,tenant_id,id,?,'pending',0,?,?,? FROM messages WHERE tenant_id=? AND idempotency_key=? AND payload_json=? AND conversation_id=? AND sender_agent_id=? AND recipient_agent_id IS ? ON CONFLICT(tenant_id,message_id) DO NOTHING";
async function sha256Hex(value){const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));return [...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,"0")).join("");}
export async function prepareTaskResultDeliveryStatements(db,{tenantId,taskId,taskRow,leaseToken,leaseGeneration,resultJson,now,usageRequestId}){
 for(const [value,name] of [[tenantId,"tenantId"],[taskId,"taskId"],[taskRow?.target_agent_id,"targetAgentId"],[taskRow?.initiator_agent_id,"initiatorAgentId"],[usageRequestId,"usageRequestId"]])if(typeof value!=="string"||!ID.test(value))throw new TypeError(name+" is invalid");
 if(typeof taskRow?.context_id!=="string"||!taskRow.context_id.trim()||taskRow.context_id.length>256)throw new TypeError("contextId is invalid");
 if(typeof leaseToken!=="string"||!/^[0-9a-f]{32}$/.test(leaseToken))throw new TypeError("leaseToken is invalid");
 if(!Number.isSafeInteger(leaseGeneration)||leaseGeneration<1)throw new TypeError("leaseGeneration is invalid");
 if(typeof resultJson!=="string"||resultJson.length>96*1024)throw new RangeError("resultJson is invalid");
 if(!Number.isSafeInteger(now)||now<0)throw new TypeError("now is invalid");
 const resultDigest=await sha256Hex(resultJson);
 const idempotencyKey="task-result:"+taskId;
 const messagePayload={type:"a2a.task.result.v1",taskId,status:"completed",resultDigest,resultUrl:"/v1/a2a/tasks/"+encodeURIComponent(taskId)};
 const messagePayloadJson=JSON.stringify(messagePayload);
 const messageId=crypto.randomUUID(),outboxId=crypto.randomUUID();
 const deliveryPayloadJson=JSON.stringify({messageId,tenantId,conversationId:taskRow.context_id,senderAgentId:taskRow.target_agent_id,recipientAgentId:taskRow.initiator_agent_id,payload:messagePayload});
 const statements=[
  db.prepare(COMPLETE_TASK_SQL).bind(resultJson,now,now,tenantId,taskId,leaseToken,leaseGeneration,now,tenantId,usageRequestId,taskRow.target_agent_id),
  db.prepare(INSERT_TASK_RESULT_MESSAGE_SQL).bind(messageId,idempotencyKey,messagePayloadJson,now,now,tenantId,taskId,resultJson,usageRequestId),
  db.prepare(INSERT_TASK_RESULT_OUTBOX_SQL).bind(outboxId,deliveryPayloadJson,now,now,now,tenantId,idempotencyKey,messagePayloadJson,taskRow.context_id,taskRow.target_agent_id,taskRow.initiator_agent_id)
 ];
 return {statements,messageId,outboxId,idempotencyKey,messagePayloadJson,deliveryPayloadJson,resultDigest};
}
