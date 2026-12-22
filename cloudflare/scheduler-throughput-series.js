const LANES=Object.freeze(["agent_interconnect","security_permissions","billing_operations","platform_operations","quality_infrastructure"]);
const OUTCOMES=Object.freeze(["completed","retry_scheduled","terminal_failure","lease_expired"]);
const MAX_DAYS=90;
function validate(now,days){if(!Number.isSafeInteger(now)||now<0)throw new RangeError("now is invalid");if(!Number.isInteger(days)||days<1||days>MAX_DAYS)throw new RangeError("days is invalid");}
function count(value){const n=Number(value??0);return Number.isSafeInteger(n)&&n>=0?n:0;}
/** Read daily scheduler attempt throughput grouped by UTC date, lane and outcome. */
export async function getSchedulerThroughputSeries(db,{now=Math.floor(Date.now()/1000),days=30}={}) {
 validate(now,days);
 const windowStart=now-days*86400;
 const result=await db.prepare("SELECT strftime('%Y-%m-%d',finished_at,'unixepoch') AS day,lane,outcome,COUNT(*) AS attempt_count FROM automation_task_attempts WHERE finished_at>=? AND finished_at<=? GROUP BY day,lane,outcome ORDER BY day ASC,lane ASC,outcome ASC")
 .bind(windowStart,now).all();
 const items=(result.results||[]).filter(row=>typeof row.day==="string"&&/^\\d{4}-\\d{2}-\\d{2}$/.test(row.day)&&LANES.includes(row.lane)&&OUTCOMES.includes(row.outcome))
 .map(row=>({day:row.day,lane:row.lane,outcome:row.outcome,attempts:count(row.attempt_count)}));
 return {generatedAt:now,windowStart,days,timezone:"UTC",totals:{
  attempts:items.reduce((sum,x)=>sum+x.attempts,0),
  completed:items.filter(x=>x.outcome==="completed").reduce((sum,x)=>sum+x.attempts,0),
  retries:items.filter(x=>x.outcome==="retry_scheduled"||x.outcome==="lease_expired").reduce((sum,x)=>sum+x.attempts,0),
  terminalFailures:items.filter(x=>x.outcome==="terminal_failure").reduce((sum,x)=>sum+x.attempts,0)
 },items};
}
export {LANES,OUTCOMES,MAX_DAYS};
