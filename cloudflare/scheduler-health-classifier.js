function int(v,min=0){return Number.isSafeInteger(v)&&v>=min;}
function deny(reason){return {status:"unknown",reason,signals:[]};}
const MAP={
 queueDepth:["degradedQueueDepth","criticalQueueDepth"],
 oldestQueuedAgeSeconds:["degradedQueueAgeSeconds","criticalQueueAgeSeconds"],
 expiredLeaseCount:["degradedExpiredLeases","criticalExpiredLeases"],
 failureRateBps:["degradedFailureRateBps","criticalFailureRateBps"]
};
const DEFAULTS=Object.freeze({degradedQueueDepth:100,criticalQueueDepth:500,degradedQueueAgeSeconds:30,criticalQueueAgeSeconds:120,degradedExpiredLeases:1,criticalExpiredLeases:5,degradedFailureRateBps:100,criticalFailureRateBps:1000});
function validThresholds(v){
 if(!v||typeof v!=="object"||Array.isArray(v))return false;
 return Object.values(MAP).every(([low,high])=>int(v[low],1)&&int(v[high],1)&&v[high]>v[low])&&v.criticalFailureRateBps<=10000;
}
export function classifySchedulerOperationalHealth({queueDepth,oldestQueuedAgeSeconds,expiredLeaseCount,failedDispatches,totalDispatches,thresholds=DEFAULTS}={}){
 if(![queueDepth,oldestQueuedAgeSeconds,expiredLeaseCount,failedDispatches,totalDispatches].every(value => int(value))||failedDispatches>totalDispatches||!validThresholds(thresholds))return deny("metrics_invalid");
 const failureRateBps=totalDispatches===0?0:Number((BigInt(failedDispatches)*10000n)/BigInt(totalDispatches));
 const metrics={queueDepth,oldestQueuedAgeSeconds,expiredLeaseCount,failureRateBps},critical=[],degraded=[];
 for(const [metric,value] of Object.entries(metrics)){
  const [lowKey,highKey]=MAP[metric];
  if(value>=thresholds[highKey])critical.push(metric);
  else if(value>=thresholds[lowKey])degraded.push(metric);
 }
 return {status:critical.length?"critical":degraded.length?"degraded":"healthy",reason:"scheduler_health_classified",signals:[...critical,...degraded],metrics};
}
