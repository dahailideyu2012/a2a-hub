const LANES=Object.freeze(["agent_interconnect","security_permissions","billing_operations","platform_operations","quality_infrastructure"]);
const SEVERITIES=Object.freeze(["warning","critical"]);
const STATES=Object.freeze(["open","resolved"]);
function validate({lane,severity,state}) {
 if(lane!=null&&!LANES.includes(lane)) throw new TypeError("lane is invalid");
 if(severity!=null&&!SEVERITIES.includes(severity)) throw new TypeError("severity is invalid");
 if(state!=null&&!STATES.includes(state)) throw new TypeError("state is invalid");
}
function count(value){const n=Number(value??0);return Number.isSafeInteger(n)&&n>=0?n:0;}
function timestamp(value){if(value==null)return null;const n=Number(value);return Number.isSafeInteger(n)&&n>=0?n:null;}
/** Read aggregate current/historical alert state without selecting alert keys. */
export async function getSchedulerAlertStateSummary(db,{lane=null,severity=null,state=null}={}) {
 validate({lane,severity,state});
 const result=await db.prepare("SELECT lane,severity,state,COUNT(*) AS alert_count,SUM(occurrences) AS occurrence_count,MAX(last_seen_at) AS latest_seen_at FROM scheduler_alerts WHERE (? IS NULL OR lane=?) AND (? IS NULL OR severity=?) AND (? IS NULL OR state=?) GROUP BY lane,severity,state ORDER BY lane,severity,state")
 .bind(lane??null,lane??null,severity??null,severity??null,state??null,state??null).all();
 const rows=new Map();
 for(const row of result.results||[]) {
  if(!LANES.includes(row.lane)||!SEVERITIES.includes(row.severity)||!STATES.includes(row.state)) continue;
  rows.set([row.lane,row.severity,row.state].join(":"),{
   lane:row.lane,severity:row.severity,state:row.state,alertCount:count(row.alert_count),
   occurrences:count(row.occurrence_count),latestSeenAt:timestamp(row.latest_seen_at)
  });
 }
 const items=[];
 for(const laneName of LANES) for(const severityName of SEVERITIES) for(const stateName of STATES) {
  if(lane&&lane!==laneName||severity&&severity!==severityName||state&&state!==stateName) continue;
  items.push(rows.get([laneName,severityName,stateName].join(":"))||{
   lane:laneName,severity:severityName,state:stateName,alertCount:0,occurrences:0,latestSeenAt:null
  });
 }
 return {filters:{lane,severity,state},totals:{
  alerts:items.reduce((sum,x)=>sum+x.alertCount,0),
  occurrences:items.reduce((sum,x)=>sum+x.occurrences,0),
  openAlerts:items.filter(x=>x.state==="open").reduce((sum,x)=>sum+x.alertCount,0),
  criticalOpenAlerts:items.filter(x=>x.state==="open"&&x.severity==="critical").reduce((sum,x)=>sum+x.alertCount,0)
 },items};
}
export {LANES,SEVERITIES,STATES};
