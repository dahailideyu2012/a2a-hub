const LANES=["agent_interconnect","security_permissions","billing_operations","platform_operations","quality_infrastructure"];
const TYPES=["backlog_high","oldest_ready_high","expired_leases","retry_spike","terminal_failures"];
function integer(v,n,min,max){if(!Number.isSafeInteger(v)||v<min||v>max)throw new RangeError(n+" is invalid");}
export async function getSchedulerAlertResolutionLatency(db,{from,to,lane=null,alertType=null,limit=25}={}){
 integer(from,"from",0,Number.MAX_SAFE_INTEGER);integer(to,"to",1,Number.MAX_SAFE_INTEGER);
 if(to<=from||to-from>2592000)throw new RangeError("time window is invalid");
 if(lane!==null&&!LANES.includes(lane))throw new TypeError("lane is invalid");
 if(alertType!==null&&!TYPES.includes(alertType))throw new TypeError("alertType is invalid");
 integer(limit,"limit",1,25);
 const r=await db.prepare("WITH opened AS (SELECT e.lane,e.alert_type,e.occurred_at AS opened_at,(SELECT MIN(x.id) FROM scheduler_alert_events x WHERE x.alert_key=e.alert_key AND x.event_type='resolved' AND x.id>e.id) AS resolved_id FROM scheduler_alert_events e WHERE e.event_type='opened' AND e.occurred_at>=? AND e.occurred_at<? AND (? IS NULL OR e.lane=?) AND (? IS NULL OR e.alert_type=?)),paired AS (SELECT o.lane,o.alert_type,o.opened_at,x.occurred_at AS resolved_at FROM opened o LEFT JOIN scheduler_alert_events x ON x.id=o.resolved_id) SELECT lane,alert_type,CASE WHEN resolved_at IS NULL THEN 'unresolved' WHEN resolved_at-opened_at<300 THEN 'under_5m' WHEN resolved_at-opened_at<3600 THEN '5m_to_1h' WHEN resolved_at-opened_at<86400 THEN '1h_to_24h' ELSE 'over_24h' END AS resolution_band,COUNT(*) AS alert_count,AVG(CASE WHEN resolved_at>=opened_at THEN resolved_at-opened_at ELSE 0 END) AS average_resolution_seconds,MAX(CASE WHEN resolved_at>=opened_at THEN resolved_at-opened_at ELSE 0 END) AS max_resolution_seconds FROM paired GROUP BY lane,alert_type,resolution_band ORDER BY lane ASC,alert_type ASC,CASE resolution_band WHEN 'under_5m' THEN 0 WHEN '5m_to_1h' THEN 1 WHEN '1h_to_24h' THEN 2 WHEN 'over_24h' THEN 3 ELSE 4 END LIMIT ?").bind(from,to,lane,lane,alertType,alertType,limit).all();
 const items=(r.results||[]).map(x=>({lane:x.lane,alertType:x.alert_type,resolutionBand:x.resolution_band,alertCount:Number(x.alert_count||0),averageResolutionSeconds:x.average_resolution_seconds==null?null:Number(x.average_resolution_seconds),maxResolutionSeconds:x.max_resolution_seconds==null?null:Number(x.max_resolution_seconds)}));
 return {from,to,groupCount:items.length,totalAlerts:items.reduce((s,x)=>s+x.alertCount,0),items};
}
