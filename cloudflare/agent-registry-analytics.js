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

export async function getAgentRegistryEndpointCoverage(db,tenantId){
 validTenant(tenantId);
 const result=await db.prepare("SELECT status,protocol,COUNT(*) AS agent_count,SUM(CASE WHEN endpoint IS NOT NULL AND TRIM(endpoint)<>'' THEN 1 ELSE 0 END) AS configured_count,SUM(CASE WHEN endpoint IS NULL OR TRIM(endpoint)='' THEN 1 ELSE 0 END) AS missing_count FROM agents WHERE tenant_id=? GROUP BY status,protocol ORDER BY status ASC,protocol ASC").bind(tenantId).all();
 return {groups:(result.results||[]).map(r=>({status:r.status,protocol:r.protocol,agentCount:Number(r.agent_count||0),endpointConfiguredCount:Number(r.configured_count||0),endpointMissingCount:Number(r.missing_count||0)}))};
}

const HOUR=3600;
export async function getAgentRegistryAgeSummary(db,tenantId,{asOf}={}){
 validTenant(tenantId);
 if(!Number.isSafeInteger(asOf)||asOf<30*DAY)throw new RangeError("Agent analytics asOf is invalid");
 const result=await db.prepare("SELECT status,protocol,CASE WHEN created_at>=? THEN '0-1d' WHEN created_at>=? THEN '1-7d' WHEN created_at>=? THEN '7-30d' ELSE '30d+' END AS age_bucket,COUNT(*) AS agent_count,MIN(created_at) AS first_created_at,MAX(created_at) AS last_created_at FROM agents WHERE tenant_id=? AND created_at<=? GROUP BY status,protocol,age_bucket ORDER BY status ASC,protocol ASC,CASE age_bucket WHEN '0-1d' THEN 0 WHEN '1-7d' THEN 1 WHEN '7-30d' THEN 2 ELSE 3 END ASC").bind(asOf-DAY,asOf-7*DAY,asOf-30*DAY,tenantId,asOf).all();
 return {asOf,groups:(result.results||[]).map(r=>({status:r.status,protocol:r.protocol,ageBucket:r.age_bucket,agentCount:Number(r.agent_count||0),firstCreatedAt:r.first_created_at,lastCreatedAt:r.last_created_at}))};
}
export async function getAgentRegistryLastUpdateAgeSummary(db,tenantId,{asOf}={}){
 validTenant(tenantId);
 if(!Number.isSafeInteger(asOf)||asOf<30*DAY)throw new RangeError("Agent analytics asOf is invalid");
 const result=await db.prepare("SELECT status,protocol,CASE WHEN updated_at>=? THEN '0-1d' WHEN updated_at>=? THEN '1-7d' WHEN updated_at>=? THEN '7-30d' ELSE '30d+' END AS update_age_bucket,COUNT(*) AS agent_count,MIN(updated_at) AS first_updated_at,MAX(updated_at) AS last_updated_at FROM agents WHERE tenant_id=? AND updated_at<=? GROUP BY status,protocol,update_age_bucket ORDER BY status ASC,protocol ASC,CASE update_age_bucket WHEN '0-1d' THEN 0 WHEN '1-7d' THEN 1 WHEN '7-30d' THEN 2 ELSE 3 END ASC").bind(asOf-DAY,asOf-7*DAY,asOf-30*DAY,tenantId,asOf).all();
 return {asOf,groups:(result.results||[]).map(r=>({status:r.status,protocol:r.protocol,updateAgeBucket:r.update_age_bucket,agentCount:Number(r.agent_count||0),firstUpdatedAt:r.first_updated_at,lastUpdatedAt:r.last_updated_at}))};
}
export async function getAgentRegistryEndpointCoverageDaily(db,tenantId,{since,until}={}){
 validRange(tenantId,{since,until});
 const result=await db.prepare("SELECT strftime('%Y-%m-%d',created_at,'unixepoch') AS day,status,protocol,COUNT(*) AS agent_count,SUM(CASE WHEN endpoint IS NOT NULL AND TRIM(endpoint)<>'' THEN 1 ELSE 0 END) AS configured_count,SUM(CASE WHEN endpoint IS NULL OR TRIM(endpoint)='' THEN 1 ELSE 0 END) AS missing_count FROM agents WHERE tenant_id=? AND created_at>=? AND created_at<? GROUP BY day,status,protocol ORDER BY day ASC,status ASC,protocol ASC").bind(tenantId,since,until).all();
 return {period:{since,until},days:(result.results||[]).map(r=>({day:r.day,status:r.status,protocol:r.protocol,agentCount:Number(r.agent_count||0),endpointConfiguredCount:Number(r.configured_count||0),endpointMissingCount:Number(r.missing_count||0)}))};
}
