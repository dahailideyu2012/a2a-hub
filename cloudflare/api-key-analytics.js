const DAY = 86400;
function validate(tenantId, now) {
  if (typeof tenantId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(tenantId)) throw new TypeError("tenantId is invalid");
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("timestamp is invalid");
}

export async function getApiKeyExpiryHorizon(db, tenantId, now = Math.floor(Date.now() / 1000)) {
  validate(tenantId, now);
  const result = await db.prepare(
    "SELECT CASE WHEN expires_at IS NULL THEN 'never' WHEN expires_at<=? THEN 'expired' WHEN expires_at<=? THEN 'within_7_days' WHEN expires_at<=? THEN 'within_30_days' WHEN expires_at<=? THEN 'within_90_days' ELSE 'beyond_90_days' END AS horizon,COUNT(*) AS key_count FROM api_keys WHERE tenant_id=? AND status='active' GROUP BY horizon ORDER BY CASE horizon WHEN 'expired' THEN 0 WHEN 'within_7_days' THEN 1 WHEN 'within_30_days' THEN 2 WHEN 'within_90_days' THEN 3 WHEN 'beyond_90_days' THEN 4 ELSE 5 END ASC"
  ).bind(now, now + 7 * DAY, now + 30 * DAY, now + 90 * DAY, tenantId).all();
  return { asOf: now, groups: (result.results || []).map(row => ({ horizon: row.horizon, keyCount: Number(row.key_count || 0) })) };
}

export async function getApiKeyAgeSummary(db, tenantId, now = Math.floor(Date.now() / 1000)) {
  validate(tenantId, now);
  const result = await db.prepare(
    "SELECT CASE WHEN created_at>=? THEN '0_30_days' WHEN created_at>=? THEN '31_90_days' WHEN created_at>=? THEN '91_180_days' ELSE '181_plus_days' END AS age_bucket,COUNT(*) AS key_count FROM api_keys WHERE tenant_id=? AND status='active' GROUP BY age_bucket ORDER BY CASE age_bucket WHEN '0_30_days' THEN 0 WHEN '31_90_days' THEN 1 WHEN '91_180_days' THEN 2 ELSE 3 END ASC"
  ).bind(now - 30 * DAY, now - 90 * DAY, now - 180 * DAY, tenantId).all();
  return { asOf: now, groups: (result.results || []).map(row => ({ ageBucket: row.age_bucket, keyCount: Number(row.key_count || 0) })) };
}

export async function getApiKeyScopeDistribution(db, tenantId) {
  if (typeof tenantId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(tenantId)) throw new TypeError("tenantId is invalid");
  const result = await db.prepare(
    "SELECT scopes.value AS scope,COUNT(DISTINCT k.id) AS key_count FROM api_keys k JOIN json_each(k.scopes_json) AS scopes WHERE k.tenant_id=? AND k.status='active' AND scopes.type='text' AND scopes.value<>'' GROUP BY scopes.value ORDER BY key_count DESC,scope ASC"
  ).bind(tenantId).all();
  return { groups: (result.results || []).map(row => ({ scope: row.scope, keyCount: Number(row.key_count || 0) })) };
}


export async function getApiKeyLastUsedHorizon(db,tenantId,now=Math.floor(Date.now()/1000)){
 validate(tenantId,now);
 const result=await db.prepare("SELECT CASE WHEN last_used_at IS NULL THEN 'never_used' WHEN last_used_at>=? THEN 'within_7_days' WHEN last_used_at>=? THEN 'within_30_days' WHEN last_used_at>=? THEN 'within_90_days' ELSE '90_days_plus' END AS usage_horizon,COUNT(*) AS key_count FROM api_keys WHERE tenant_id=? AND status='active' GROUP BY usage_horizon ORDER BY CASE usage_horizon WHEN 'never_used' THEN 0 WHEN 'within_7_days' THEN 1 WHEN 'within_30_days' THEN 2 WHEN 'within_90_days' THEN 3 ELSE 4 END ASC")
  .bind(now-7*DAY,now-30*DAY,now-90*DAY,tenantId).all();
 return {asOf:now,groups:(result.results||[]).map(row=>({usageHorizon:row.usage_horizon,keyCount:Number(row.key_count||0)}))};
}

export async function getApiKeyCreatedDaily(db,tenantId,{since,until}={}){
 validate(tenantId,since??0);
 if(!Number.isSafeInteger(since)||since<0||!Number.isSafeInteger(until)||until<=since||until-since>366*DAY)throw new RangeError("API key creation range is invalid or exceeds 366 days");
 const result=await db.prepare("SELECT strftime('%Y-%m-%d',created_at,'unixepoch') AS day,status,COUNT(*) AS key_count FROM api_keys WHERE tenant_id=? AND created_at>=? AND created_at<? GROUP BY day,status ORDER BY day ASC,status ASC")
  .bind(tenantId,since,until).all();
 return {period:{since,until},days:(result.results||[]).map(row=>({day:row.day,status:row.status,keyCount:Number(row.key_count||0)}))};
}

export async function getApiKeyRevocationDaily(db,tenantId,{since,until}={}){
 validate(tenantId,since??0);
 if(!Number.isSafeInteger(since)||since<0||!Number.isSafeInteger(until)||until<=since||until-since>366*DAY)throw new RangeError("API key revocation range is invalid or exceeds 366 days");
 const result=await db.prepare("SELECT strftime('%Y-%m-%d',occurred_at,'unixepoch') AS day,COUNT(*) AS revocation_count FROM audit_events WHERE tenant_id=? AND action='api_key.revoked' AND resource_type='api_key' AND outcome='success' AND occurred_at>=? AND occurred_at<? GROUP BY day ORDER BY day ASC")
  .bind(tenantId,since,until).all();
 return {period:{since,until},days:(result.results||[]).map(row=>({day:row.day,revocationCount:Number(row.revocation_count||0)}))};
}


export async function getApiKeyLastUsedDaily(db, tenantId, { since, until } = {}) {
  validate(tenantId, since ?? 0);
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(until) || until <= since || until - since > 366 * DAY) {
    throw new RangeError("API key last-used range is invalid or exceeds 366 days");
  }
  const result = await db.prepare(
    "SELECT strftime('%Y-%m-%d',last_used_at,'unixepoch') AS day,status,COUNT(*) AS key_count FROM api_keys WHERE tenant_id=? AND last_used_at>=? AND last_used_at<? GROUP BY day,status ORDER BY day ASC,status ASC"
  ).bind(tenantId, since, until).all();
  return { period: { since, until }, days: (result.results || []).map(row => ({ day: row.day, status: row.status, keyCount: Number(row.key_count || 0) })) };
}

export async function getApiKeyExpiryDaily(db, tenantId, { since, until } = {}) {
  validate(tenantId, since ?? 0);
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(until) || until <= since || until - since > 366 * DAY) {
    throw new RangeError("API key expiry range is invalid or exceeds 366 days");
  }
  const result = await db.prepare(
    "SELECT strftime('%Y-%m-%d',expires_at,'unixepoch') AS day,COUNT(*) AS key_count FROM api_keys WHERE tenant_id=? AND status='active' AND expires_at IS NOT NULL AND expires_at>=? AND expires_at<? GROUP BY day ORDER BY day ASC"
  ).bind(tenantId, since, until).all();
  return { period: { since, until }, days: (result.results || []).map(row => ({ day: row.day, keyCount: Number(row.key_count || 0) })) };
}

export async function getApiKeyPrivilegeTierSummary(db, tenantId) {
  if (typeof tenantId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(tenantId)) throw new TypeError("tenantId is invalid");
  const result = await db.prepare(
    "SELECT CASE WHEN EXISTS (SELECT 1 FROM json_each(k.scopes_json) s WHERE s.value IN ('*','keys:admin')) THEN 'admin' WHEN EXISTS (SELECT 1 FROM json_each(k.scopes_json) s WHERE s.value IN ('agents:write','billing:write','keys:write','messages:cancel','messages:send','sessions:write','tasks:cancel','tasks:write')) THEN 'write' WHEN EXISTS (SELECT 1 FROM json_each(k.scopes_json) s WHERE s.value IN ('agents:read','audit:read','billing:read','keys:read','messages:read','sessions:read','tasks:read','usage:read')) THEN 'read_only' ELSE 'no_access' END AS privilege_tier,COUNT(*) AS key_count FROM api_keys k WHERE k.tenant_id=? AND k.status='active' GROUP BY privilege_tier ORDER BY CASE privilege_tier WHEN 'admin' THEN 0 WHEN 'write' THEN 1 WHEN 'read_only' THEN 2 ELSE 3 END ASC"
  ).bind(tenantId).all();
  return { groups: (result.results || []).map(row => ({ privilegeTier: row.privilege_tier, keyCount: Number(row.key_count || 0) })) };
}
