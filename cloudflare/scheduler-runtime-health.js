const LANES=["agent_interconnect","security_permissions","billing_operations","platform_operations","quality_infrastructure"];
const OUTCOMES=["completed","retry_scheduled","terminal_failure","lease_expired"];
function integer(v,n){if(!Number.isSafeInteger(v)||v<0)throw new RangeError(n+" is invalid");}
export async function getSchedulerRuntimeHealth(db,{now=Math.floor(Date.now()/1000)}={}){
 integer(now,"now");
 const [tasks,alerts,attempts]=await Promise.all([
  db.prepare("SELECT lane,COUNT(*) AS total_count,SUM(CASE WHEN status='ready' THEN 1 ELSE 0 END) AS ready_count,SUM(CASE WHEN status='blocked' THEN 1 ELSE 0 END) AS blocked_count,SUM(CASE WHEN status='leased' THEN 1 ELSE 0 END) AS leased_count,SUM(CASE WHEN status='leased' AND lease_expires_at<=? THEN 1 ELSE 0 END) AS expired_lease_count,SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) AS completed_count,SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed_count,SUM(CASE WHEN status='cancelled' THEN 1 ELSE 0 END) AS cancelled_count,MAX(updated_at) AS last_task_update FROM automation_tasks GROUP BY lane").bind(now).all(),
  db.prepare("SELECT lane,severity,COUNT(*) AS open_alert_count FROM scheduler_alerts WHERE state='open' GROUP BY lane,severity").all(),
  db.prepare("SELECT lane,outcome,COUNT(*) AS attempt_count FROM automation_task_attempts WHERE finished_at>=? GROUP BY lane,outcome").bind(now-86400).all()
 ]);
 const tm=new Map((tasks.results||[]).map(x=>[x.lane,x])),am=new Map(),hm=new Map();
 for(const x of alerts.results||[])am.set(x.lane+":"+x.severity,Number(x.open_alert_count||0));
 for(const x of attempts.results||[])hm.set(x.lane+":"+x.outcome,Number(x.attempt_count||0));
 const items=LANES.map(lane=>{const x=tm.get(lane)||{};const n=k=>Number(x[k]||0);let attemptsLast24h=0;for(const outcome of OUTCOMES)attemptsLast24h+=hm.get(lane+":"+outcome)||0;return {lane,totalTasks:n("total_count"),ready:n("ready_count"),blocked:n("blocked_count"),leased:n("leased_count"),expiredLeases:n("expired_lease_count"),completed:n("completed_count"),failed:n("failed_count"),cancelled:n("cancelled_count"),openWarningAlerts:am.get(lane+":warning")||0,openCriticalAlerts:am.get(lane+":critical")||0,attemptsLast24h,lastTaskUpdate:x.last_task_update==null?null:Number(x.last_task_update)};});
 const keys=["totalTasks","ready","blocked","leased","expiredLeases","completed","failed","cancelled","openWarningAlerts","openCriticalAlerts","attemptsLast24h"];
 const totals=Object.fromEntries(keys.map(k=>[k,items.reduce((sum,x)=>sum+x[k],0)]));
 return {asOf:now,windowSeconds:86400,totals,items};
}
