const MAX_HISTORY_SECONDS = 86400;
const MAX_HISTORY_ROWS = 1440;

function validateTenant(tenantId){
 if(typeof tenantId!=="string"||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(tenantId))throw new TypeError("tenantId is invalid");
}
function validateWindow({since,until,limit=MAX_HISTORY_ROWS}={},maxRows=MAX_HISTORY_ROWS){
 if(!Number.isSafeInteger(since)||since<0||!Number.isSafeInteger(until)||until<=since||until-since>MAX_HISTORY_SECONDS)throw new RangeError("rate limit history range is invalid");
 if(!Number.isSafeInteger(limit)||limit<1||limit>maxRows)throw new RangeError("rate limit history limit is invalid");
}

export async function getRateLimitCurrentUsage(db,tenantId,{now,limit,windowSeconds=60}={}){
 validateTenant(tenantId);
 if(!Number.isSafeInteger(now)||now<0)throw new RangeError("rate limit now is invalid");
 if(!Number.isSafeInteger(limit)||limit<1||limit>100000)throw new RangeError("rate limit limit is invalid");
 if(!Number.isSafeInteger(windowSeconds)||windowSeconds<1||windowSeconds>86400)throw new RangeError("rate limit window is invalid");
 const windowStart=Math.floor(now/windowSeconds)*windowSeconds;
 const row=await db.prepare("SELECT count,updated_at FROM api_rate_limits WHERE tenant_id=? AND bucket='api:v1' AND window_start=? LIMIT 1").bind(tenantId,windowStart).first();
 const used=Number(row?.count||0);
 return {bucket:"api:v1",windowStart,resetAt:windowStart+windowSeconds,limit,used,remaining:Math.max(0,limit-used),updatedAt:row?.updated_at??null};
}

export async function getRateLimitWindowHistory(db,tenantId,{since,until,limit=MAX_HISTORY_ROWS}={}){
 validateTenant(tenantId);validateWindow({since,until,limit});
 const result=await db.prepare("SELECT window_start,count,updated_at FROM api_rate_limits WHERE tenant_id=? AND bucket='api:v1' AND window_start>=? AND window_start<? ORDER BY window_start ASC LIMIT ?").bind(tenantId,since,until,limit).all();
 return {period:{since,until},windows:(result.results||[]).map(r=>({windowStart:Number(r.window_start),count:Number(r.count||0),updatedAt:r.updated_at}))};
}

export async function getRateLimitPeakWindows(db,tenantId,{since,until,limit=10}={}){
 validateTenant(tenantId);validateWindow({since,until,limit},10);
 const result=await db.prepare("SELECT window_start,count,updated_at FROM api_rate_limits WHERE tenant_id=? AND bucket='api:v1' AND window_start>=? AND window_start<? ORDER BY count DESC,window_start ASC LIMIT ?").bind(tenantId,since,until,limit).all();
 return {period:{since,until},windows:(result.results||[]).map(r=>({windowStart:Number(r.window_start),count:Number(r.count||0),updatedAt:r.updated_at}))};
}
