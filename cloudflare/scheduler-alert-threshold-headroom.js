const LANES=["agent_interconnect","security_permissions","billing_operations","platform_operations","quality_infrastructure"];
const TYPES=["backlog_high","oldest_ready_high","expired_leases","retry_spike","terminal_failures"];
function int(v,n,min,max){if(!Number.isSafeInteger(v)||v<min||v>max)throw new RangeError(n+" is invalid");}
export async function getSchedulerAlertThresholdHeadroom(db,{lane=null,alertType=null,limit=25}={}){
 if(lane!==null&&!LANES.includes(lane))throw new TypeError("lane is invalid");
 if(alertType!==null&&!TYPES.includes(alertType))throw new TypeError("alertType is invalid");
 int(limit,"limit",1,25);
 const r=await db.prepare("SELECT lane,alert_type,severity,COUNT(*) AS alert_count,MIN(threshold_value-current_value) AS min_headroom,SUM(current_value) AS current_total,SUM(threshold_value) AS threshold_total,MAX(CASE WHEN threshold_value>0 THEN CAST(current_value AS REAL)*100.0/threshold_value END) AS max_pressure_percent FROM scheduler_alerts WHERE state='open' AND (? IS NULL OR lane=?) AND (? IS NULL OR alert_type=?) GROUP BY lane,alert_type,severity ORDER BY lane,alert_type,severity LIMIT ?").bind(lane,lane,alertType,alertType,limit).all();
 const items=(r.results||[]).map(x=>({lane:x.lane,alertType:x.alert_type,severity:x.severity,alertCount:Number(x.alert_count||0),minHeadroom:x.min_headroom==null?null:Number(x.min_headroom),currentTotal:Number(x.current_total||0),thresholdTotal:Number(x.threshold_total||0),maxPressurePercent:x.max_pressure_percent==null?null:Number(x.max_pressure_percent)}));
 return {totalAlerts:items.reduce((s,x)=>s+x.alertCount,0),items};
}
