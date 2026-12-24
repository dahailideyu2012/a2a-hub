const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
function safe(v){return Number.isSafeInteger(v);}
export function aggregateUsagePeriod(events,{tenantId,periodStart,periodEnd}={}){
 if(typeof tenantId!=="string"||!ID.test(tenantId))throw new TypeError("tenantId is invalid");
 if(!safe(periodStart)||!safe(periodEnd)||periodStart<0||periodEnd<=periodStart||periodEnd-periodStart>366*86400)throw new RangeError("period bounds are invalid");
 if(!Array.isArray(events)||events.length>10000)throw new RangeError("events must contain at most 10000 rows");
 const byEvent=new Map(),byRequest=new Map(),totals=new Map();let totalUnits=0,eventCount=0;
 for(const e of events){
  if(!e||typeof e!=="object"||Array.isArray(e)||e.tenantId!==tenantId||!ID.test(e.eventId||"")||!ID.test(e.requestId||"")||!ID.test(e.metric||""))throw new TypeError("usage event identity or tenant is invalid");
  if(!safe(e.occurredAt)||e.occurredAt<periodStart||e.occurredAt>=periodEnd)throw new RangeError("event is outside the requested period");
  if(!safe(e.units)||e.units<1||e.units>1000000)throw new RangeError("event units are invalid");
  const fingerprint=JSON.stringify([tenantId,e.requestId,e.metric,e.units,e.occurredAt]);
  const prior=byEvent.get(e.eventId);if(prior){if(prior!==fingerprint)throw new TypeError("event ID reused with different usage data");continue;}
  const request=byRequest.get(e.requestId);if(request){if(request!==fingerprint)throw new TypeError("request ID reused with different usage data");byEvent.set(e.eventId,fingerprint);continue;}
  byEvent.set(e.eventId,fingerprint);byRequest.set(e.requestId,fingerprint);
 }
 const rows=events.filter(e=>byEvent.get(e.eventId)===JSON.stringify([tenantId,e.requestId,e.metric,e.units,e.occurredAt])).filter((e,i,a)=>a.findIndex(x=>x.requestId===e.requestId)===i).sort((a,b)=>a.occurredAt-b.occurredAt||(a.eventId<b.eventId?-1:a.eventId>b.eventId?1:0));
 for(const e of rows){const next=(totals.get(e.metric)||0)+e.units;if(!safe(next)||!safe(totalUnits+e.units))throw new RangeError("usage total exceeds safe integer range");totals.set(e.metric,next);totalUnits+=e.units;eventCount++;}
 return {tenantId,periodStart,periodEnd,eventCount,totalUnits,byMetric:[...totals.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([metric,units])=>({metric,units}))};
}
