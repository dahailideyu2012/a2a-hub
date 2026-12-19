const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
function validateTenant(tenantId){if(typeof tenantId!=="string"||!ID.test(tenantId))throw new TypeError("tenantId is invalid");}
function validateRange(tenantId,{since,until}={}){validateTenant(tenantId);if(!Number.isSafeInteger(since)||since<0||!Number.isSafeInteger(until)||until<=since||until-since>366*86400)throw new RangeError("agent analytics range is invalid");}
export async function getAgentCapabilitySummary(db,tenantId){
 validateTenant(tenantId);
 const result=await db.prepare("SELECT capability,COUNT(DISTINCT agent_id) AS agent_count FROM (SELECT a.id AS agent_id,j.key AS capability FROM agents a JOIN json_each(a.capabilities_json) j WHERE a.tenant_id=? AND j.type='true' AND j.key<>'skills' UNION ALL SELECT a.id AS agent_id,s.value AS capability FROM agents a JOIN json_each(COALESCE(json_extract(a.capabilities_json,'$.skills'),'[]')) s WHERE a.tenant_id=? AND s.type='text' AND s.value<>'') GROUP BY capability ORDER BY agent_count DESC,capability ASC").bind(tenantId,tenantId).all();
 return {groups:(result.results||[]).map(r=>({capability:r.capability,agentCount:Number(r.agent_count||0)}))};
}
export async function getAgentEndpointSummary(db,tenantId){
 validateTenant(tenantId);
 const result=await db.prepare("SELECT status,CASE WHEN endpoint IS NULL OR endpoint='' THEN 'not_configured' ELSE 'configured' END AS endpoint_state,COUNT(*) AS agent_count FROM agents WHERE tenant_id=? GROUP BY status,endpoint_state ORDER BY status ASC,endpoint_state ASC").bind(tenantId).all();
 return {groups:(result.results||[]).map(r=>({status:r.status,endpointState:r.endpoint_state,agentCount:Number(r.agent_count||0)}))};
}
export async function getAgentRegistrationDaily(db,tenantId,{since,until}={}){
 validateRange(tenantId,{since,until});
 const result=await db.prepare("SELECT strftime('%Y-%m-%d',created_at,'unixepoch') AS day,protocol,status,COUNT(*) AS agent_count FROM agents WHERE tenant_id=? AND created_at>=? AND created_at<? GROUP BY day,protocol,status ORDER BY day ASC,protocol ASC,status ASC").bind(tenantId,since,until).all();
 return {period:{since,until},days:(result.results||[]).map(r=>({day:r.day,protocol:r.protocol,status:r.status,agentCount:Number(r.agent_count||0)}))};
}
