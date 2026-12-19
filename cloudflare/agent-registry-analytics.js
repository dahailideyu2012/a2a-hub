const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DAY=86400;
function validTenant(tenantId){if(typeof tenantId!=="string"||!ID.test(tenantId))throw new TypeError("tenantId is invalid");}
function validRange(tenantId,{since,until}={}){validTenant(tenantId);if(!Number.isSafeInteger(since)||since<0||!Number.isSafeInteger(until)||until<=since)throw new RangeError("Agent analytics range is invalid");if(until-since>366*DAY)throw new RangeError("Agent analytics range exceeds 366 days");}
export async function getAgentRegistryStatusSummary(db,tenantId){
 validTenant(tenantId);
 const result=await db.prepare("SELECT status,protocol,COUNT(*) AS agent_count,MIN(created_at) AS first_created_at,MAX(updated_at) AS last_updated_at FROM agents WHERE tenant_id=? GROUP BY status,protocol ORDER BY status ASC,protocol ASC").bind(tenantId).all();
 return {groups:(result.results||[]).map(r=>({status:r.status,protocol:r.protocol,agentCount:Number(r.agent_count||0),firstCreatedAt:r.first_created_at,lastUpdatedAt:r.last_updated_at}))};
}
export async function getAgentRegistryCreatedDaily(db,tenantId,{since,until}={}){
 validRange(tenantId,{since,until});
 const result=await db.prepare("SELECT strftime('%Y-%m-%d',created_at,'unixepoch') AS day,status,protocol,COUNT(*) AS agent_count FROM agents WHERE tenant_id=? AND created_at>=? AND created_at<? GROUP BY day,status,protocol ORDER BY day ASC,status ASC,protocol ASC").bind(tenantId,since,until).all();
 return {period:{since,until},days:(result.results||[]).map(r=>({day:r.day,status:r.status,protocol:r.protocol,agentCount:Number(r.agent_count||0)}))};
}
export async function getAgentRegistryActivityDaily(db,tenantId,{since,until}={}){
 validRange(tenantId,{since,until});
 const result=await db.prepare("SELECT strftime('%Y-%m-%d',updated_at,'unixepoch') AS day,status,protocol,COUNT(*) AS agent_count FROM agents WHERE tenant_id=? AND updated_at>=? AND updated_at<? GROUP BY day,status,protocol ORDER BY day ASC,status ASC,protocol ASC").bind(tenantId,since,until).all();
 return {period:{since,until},days:(result.results||[]).map(r=>({day:r.day,status:r.status,protocol:r.protocol,agentCount:Number(r.agent_count||0)}))};
}
