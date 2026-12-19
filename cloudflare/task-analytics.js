const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
function validate(tenantId,{since,until}={}){if(typeof tenantId!=="string"||!ID.test(tenantId))throw new TypeError("tenantId is invalid");if(!Number.isSafeInteger(since)||since<0||!Number.isSafeInteger(until)||until<=since||until-since>366*86400)throw new RangeError("task analytics range is invalid");}
export async function getTaskStatusSummary(db,tenantId,{since,until}={}){
 validate(tenantId,{since,until});
 const result=await db.prepare("SELECT status,COUNT(*) AS task_count,MIN(created_at) AS first_created_at,MAX(created_at) AS last_created_at FROM a2a_tasks WHERE tenant_id=? AND created_at>=? AND created_at<? GROUP BY status ORDER BY status ASC").bind(tenantId,since,until).all();
 return {period:{since,until},groups:(result.results||[]).map(r=>({status:r.status,taskCount:Number(r.task_count||0),firstCreatedAt:r.first_created_at,lastCreatedAt:r.last_created_at}))};
}
export async function getTaskCreatedDaily(db,tenantId,{since,until}={}){
 validate(tenantId,{since,until});
 const result=await db.prepare("SELECT strftime('%Y-%m-%d',created_at,'unixepoch') AS day,status,COUNT(*) AS task_count FROM a2a_tasks WHERE tenant_id=? AND created_at>=? AND created_at<? GROUP BY day,status ORDER BY day ASC,status ASC").bind(tenantId,since,until).all();
 return {period:{since,until},days:(result.results||[]).map(r=>({day:r.day,status:r.status,taskCount:Number(r.task_count||0)}))};
}
export async function getTaskCompletionLatency(db,tenantId,{since,until}={}){
 validate(tenantId,{since,until});
 const row=await db.prepare("SELECT COUNT(*) AS completed_count,AVG(completed_at-created_at) AS average_seconds,MIN(completed_at-created_at) AS minimum_seconds,MAX(completed_at-created_at) AS maximum_seconds FROM a2a_tasks WHERE tenant_id=? AND status='completed' AND completed_at IS NOT NULL AND created_at>=? AND created_at<? AND completed_at>=created_at").bind(tenantId,since,until).first();
 return {period:{since,until},completedCount:Number(row?.completed_count||0),averageSeconds:row?.average_seconds==null?null:Number(row.average_seconds),minimumSeconds:row?.minimum_seconds==null?null:Number(row.minimum_seconds),maximumSeconds:row?.maximum_seconds==null?null:Number(row.maximum_seconds)};
}


function validateAsOf(tenantId,{asOf,maxAgeSeconds=30*86400}={}){
 if(typeof tenantId!=="string"||!ID.test(tenantId))throw new TypeError("tenantId is invalid");
 if(!Number.isSafeInteger(asOf)||asOf<0||!Number.isSafeInteger(maxAgeSeconds)||maxAgeSeconds<1||maxAgeSeconds>366*86400||asOf-maxAgeSeconds<0)throw new RangeError("task age range is invalid");
 return {since:asOf-maxAgeSeconds,asOf,maxAgeSeconds};
}

export async function getTaskOpenAgeSummary(db,tenantId,args={}){
 const {since,asOf}=validateAsOf(tenantId,args);
 const result=await db.prepare("SELECT status,CASE WHEN created_at>=? THEN '0-1h' WHEN created_at>=? THEN '1-24h' WHEN created_at>=? THEN '1-7d' ELSE '7d+' END AS age_bucket,COUNT(*) AS task_count,MIN(created_at) AS first_created_at,MAX(created_at) AS last_created_at FROM a2a_tasks WHERE tenant_id=? AND status IN ('submitted','working') AND created_at>=? AND created_at<=? GROUP BY status,age_bucket ORDER BY status ASC,CASE age_bucket WHEN '0-1h' THEN 0 WHEN '1-24h' THEN 1 WHEN '1-7d' THEN 2 ELSE 3 END ASC")
  .bind(asOf-3600,asOf-86400,asOf-7*86400,tenantId,since,asOf).all();
 return {asOf,since,groups:(result.results||[]).map(r=>({status:r.status,ageBucket:r.age_bucket,taskCount:r.task_count,firstCreatedAt:r.first_created_at,lastCreatedAt:r.last_created_at}))};
}

export async function getTaskFailureDaily(db,tenantId,{since,until}={}){
 validate(tenantId,{since,until});
 const result=await db.prepare("SELECT strftime('%Y-%m-%d',created_at,'unixepoch') AS day,COUNT(*) AS task_count,MIN(created_at) AS first_created_at,MAX(created_at) AS last_created_at FROM a2a_tasks WHERE tenant_id=? AND status='failed' AND created_at>=? AND created_at<? GROUP BY day ORDER BY day ASC")
  .bind(tenantId,since,until).all();
 return {period:{since,until},days:(result.results||[]).map(r=>({day:r.day,taskCount:r.task_count,firstCreatedAt:r.first_created_at,lastCreatedAt:r.last_created_at}))};
}

export async function getTaskCompletionSla(db,tenantId,{since,until}={}){
 validate(tenantId,{since,until});
 const result=await db.prepare("SELECT CASE WHEN completed_at-created_at<60 THEN '<1m' WHEN completed_at-created_at<300 THEN '1-5m' WHEN completed_at-created_at<1800 THEN '5-30m' ELSE '30m+' END AS latency_bucket,COUNT(*) AS task_count,AVG(completed_at-created_at) AS average_seconds,MIN(completed_at-created_at) AS minimum_seconds,MAX(completed_at-created_at) AS maximum_seconds FROM a2a_tasks WHERE tenant_id=? AND status='completed' AND completed_at IS NOT NULL AND completed_at>=created_at AND completed_at>=? AND completed_at<? GROUP BY latency_bucket ORDER BY CASE latency_bucket WHEN '<1m' THEN 0 WHEN '1-5m' THEN 1 WHEN '5-30m' THEN 2 ELSE 3 END ASC")
  .bind(tenantId,since,until).all();
 return {period:{since,until},buckets:(result.results||[]).map(r=>({latencyBucket:r.latency_bucket,taskCount:r.task_count,averageSeconds:r.average_seconds,minimumSeconds:r.minimum_seconds,maximumSeconds:r.maximum_seconds}))};
}


export async function getTaskOutboxStatusSummary(db,tenantId){
 if(typeof tenantId!=="string"||!ID.test(tenantId))throw new TypeError("tenantId is invalid");
 const result=await db.prepare("SELECT status,COUNT(*) AS outbox_count,SUM(attempts) AS total_attempts,MAX(attempts) AS max_attempts,MIN(next_attempt_at) AS earliest_next_attempt_at,MAX(next_attempt_at) AS latest_next_attempt_at FROM task_outbox WHERE tenant_id=? GROUP BY status ORDER BY status ASC").bind(tenantId).all();
 return {groups:(result.results||[]).map(r=>({status:r.status,outboxCount:Number(r.outbox_count||0),totalAttempts:Number(r.total_attempts||0),maxAttempts:Number(r.max_attempts||0),earliestNextAttemptAt:r.earliest_next_attempt_at,latestNextAttemptAt:r.latest_next_attempt_at}))};
}

export async function getTaskOutboxDaily(db,tenantId,{since,until}={}){
 validate(tenantId,{since,until});
 const result=await db.prepare("SELECT strftime('%Y-%m-%d',created_at,'unixepoch') AS day,status,COUNT(*) AS outbox_count,SUM(attempts) AS total_attempts,MAX(attempts) AS max_attempts FROM task_outbox WHERE tenant_id=? AND created_at>=? AND created_at<? GROUP BY day,status ORDER BY day ASC,status ASC").bind(tenantId,since,until).all();
 return {period:{since,until},days:(result.results||[]).map(r=>({day:r.day,status:r.status,outboxCount:Number(r.outbox_count||0),totalAttempts:Number(r.total_attempts||0),maxAttempts:Number(r.max_attempts||0)}))};
}

export async function getTaskExecutionLeaseSummary(db,tenantId,{asOf}={}){
 if(typeof tenantId!=="string"||!ID.test(tenantId))throw new TypeError("tenantId is invalid");
 if(!Number.isSafeInteger(asOf)||asOf<0)throw new RangeError("lease summary asOf is invalid");
 const result=await db.prepare("SELECT CASE WHEN execution_lease_until<=? THEN 'expired' ELSE 'active' END AS lease_state,COUNT(*) AS task_count,SUM(execution_attempts) AS total_attempts,MIN(execution_lease_until) AS earliest_lease_until,MAX(execution_lease_until) AS latest_lease_until FROM a2a_tasks WHERE tenant_id=? AND status='working' AND execution_lease_until IS NOT NULL GROUP BY lease_state ORDER BY CASE lease_state WHEN 'expired' THEN 0 ELSE 1 END").bind(asOf,tenantId).all();
 return {asOf,groups:(result.results||[]).map(r=>({leaseState:r.lease_state,taskCount:Number(r.task_count||0),totalAttempts:Number(r.total_attempts||0),earliestLeaseUntil:r.earliest_lease_until,latestLeaseUntil:r.latest_lease_until}))};
}


export async function getTaskOutboxAgeSummary(db,tenantId,{asOf,maxAgeSeconds=30*86400}={}){
 const {since}=validateAsOf(tenantId,{asOf,maxAgeSeconds});
 const result=await db.prepare("SELECT status,CASE WHEN created_at>=? THEN '0-1h' WHEN created_at>=? THEN '1-24h' WHEN created_at>=? THEN '1-7d' ELSE '7d+' END AS age_bucket,COUNT(*) AS outbox_count,SUM(COALESCE(attempts,0)) AS total_attempts,MAX(COALESCE(attempts,0)) AS max_attempts,MIN(created_at) AS first_created_at,MAX(created_at) AS last_created_at FROM task_outbox WHERE tenant_id=? AND created_at>=? AND created_at<=? GROUP BY status,age_bucket ORDER BY status ASC,CASE age_bucket WHEN '0-1h' THEN 0 WHEN '1-24h' THEN 1 WHEN '1-7d' THEN 2 ELSE 3 END ASC")
  .bind(asOf-3600,asOf-86400,asOf-7*86400,tenantId,since,asOf).all();
 return {asOf,since,groups:(result.results||[]).map(r=>({status:r.status,ageBucket:r.age_bucket,outboxCount:Number(r.outbox_count||0),totalAttempts:Number(r.total_attempts||0),maxAttempts:Number(r.max_attempts||0),firstCreatedAt:r.first_created_at,lastCreatedAt:r.last_created_at}))};
}

export async function getTaskOutboxNextAttemptDaily(db,tenantId,{since,until}={}){
 validate(tenantId,{since,until});
 const result=await db.prepare("SELECT strftime('%Y-%m-%d',next_attempt_at,'unixepoch') AS day,status,COUNT(*) AS outbox_count,MIN(next_attempt_at) AS earliest_next_attempt_at,MAX(next_attempt_at) AS latest_next_attempt_at FROM task_outbox WHERE tenant_id=? AND next_attempt_at IS NOT NULL AND next_attempt_at>=? AND next_attempt_at<? GROUP BY day,status ORDER BY day ASC,status ASC")
  .bind(tenantId,since,until).all();
 return {period:{since,until},days:(result.results||[]).map(r=>({day:r.day,status:r.status,outboxCount:Number(r.outbox_count||0),earliestNextAttemptAt:r.earliest_next_attempt_at,latestNextAttemptAt:r.latest_next_attempt_at}))};
}

export async function getTaskExecutionLeaseExpiryDaily(db,tenantId,{since,until,asOf}={}){
 validate(tenantId,{since,until});
 if(!Number.isSafeInteger(asOf)||asOf<0)throw new RangeError("lease expiry asOf is invalid");
 const result=await db.prepare("SELECT strftime('%Y-%m-%d',execution_lease_until,'unixepoch') AS day,CASE WHEN execution_lease_until<=? THEN 'expired' ELSE 'active' END AS lease_state,COUNT(*) AS task_count,SUM(COALESCE(execution_attempts,0)) AS total_attempts FROM a2a_tasks WHERE tenant_id=? AND status='working' AND execution_lease_until IS NOT NULL AND execution_lease_until>=? AND execution_lease_until<? GROUP BY day,lease_state ORDER BY day ASC,CASE lease_state WHEN 'expired' THEN 0 ELSE 1 END ASC")
  .bind(asOf,tenantId,since,until).all();
 return {period:{since,until},asOf,days:(result.results||[]).map(r=>({day:r.day,leaseState:r.lease_state,taskCount:Number(r.task_count||0),totalAttempts:Number(r.total_attempts||0)}))};
}
