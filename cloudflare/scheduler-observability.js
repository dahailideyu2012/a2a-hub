const LANES=["agent_interconnect","security_permissions","billing_operations","platform_operations","quality_infrastructure"];
const CI=new Set(["success","failure","queued","in_progress","cancelled","missing"]);
const WB=new Set(["accepted","blocked","rejected","pending","missing"]);
const SHA=/^[a-f0-9]{40}$/i;
function nowValue(now){if(!Number.isSafeInteger(now)||now<0)throw new RangeError("now is invalid");}
function integer(v,n,min,max){if(!Number.isInteger(v)||v<min||v>max)throw new RangeError(n+" is invalid");}
export async function evaluateAutomationLaneAlerts(db,{now=Math.floor(Date.now()/1000),backlogThreshold=25,oldestReadySeconds=300,expiredLeaseThreshold=1,retryThreshold=5,retryWindowSeconds=3600}={}){
 nowValue(now);integer(backlogThreshold,"backlogThreshold",1,100000);integer(oldestReadySeconds,"oldestReadySeconds",30,604800);integer(expiredLeaseThreshold,"expiredLeaseThreshold",1,10000);integer(retryThreshold,"retryThreshold",1,10000);integer(retryWindowSeconds,"retryWindowSeconds",60,604800);
 const [snap,retries,open]=await Promise.all([
  db.prepare("SELECT lane,SUM(CASE WHEN status='ready' THEN 1 ELSE 0 END) AS backlog_count,MIN(CASE WHEN status='ready' THEN available_at END) AS oldest_ready_at,SUM(CASE WHEN status='leased' AND lease_expires_at<=? THEN 1 ELSE 0 END) AS expired_leases FROM automation_tasks GROUP BY lane").bind(now).all(),
  db.prepare("SELECT lane,COUNT(*) AS retry_count FROM automation_task_attempts WHERE outcome IN ('retry_scheduled','lease_expired') AND finished_at>=? GROUP BY lane").bind(now-retryWindowSeconds).all(),
  db.prepare("SELECT alert_key,lane,alert_type,current_value,threshold_value FROM scheduler_alerts WHERE state='open'").all()
 ]);
 const retryMap=new Map((retries.results||[]).map(x=>[x.lane,Number(x.retry_count||0)]));
 const metrics=new Map((snap.results||[]).map(x=>[x.lane,x]));
 const triggered=[];
 for(const lane of LANES){const m=metrics.get(lane)||{};const backlog=Number(m.backlog_count||0),age=m.oldest_ready_at==null?0:Math.max(0,now-Number(m.oldest_ready_at)),expired=Number(m.expired_leases||0),retry=retryMap.get(lane)||0;
  if(backlog>=backlogThreshold)triggered.push({lane,type:"backlog_high",severity:backlog>=backlogThreshold*2?"critical":"warning",value:backlog,threshold:backlogThreshold});
  if(age>=oldestReadySeconds)triggered.push({lane,type:"oldest_ready_high",severity:age>=oldestReadySeconds*3?"critical":"warning",value:age,threshold:oldestReadySeconds});
  if(expired>=expiredLeaseThreshold)triggered.push({lane,type:"expired_leases",severity:"critical",value:expired,threshold:expiredLeaseThreshold});
  if(retry>=retryThreshold)triggered.push({lane,type:"retry_spike",severity:retry>=retryThreshold*2?"critical":"warning",value:retry,threshold:retryThreshold});
 }
 const activeKeys=new Set(triggered.map(x=>x.lane+":"+x.type)),openRows=open.results||[],statements=[];
 for(const a of triggered){const key=a.lane+":"+a.type,was=openRows.some(x=>x.alert_key===key);statements.push(db.prepare("INSERT INTO scheduler_alerts(alert_key,lane,alert_type,severity,state,current_value,threshold_value,first_seen_at,last_seen_at,occurrences,resolved_at) VALUES(?,?,?,?, 'open',?,?,?, ?,1,NULL) ON CONFLICT(alert_key) DO UPDATE SET severity=excluded.severity,state='open',current_value=excluded.current_value,threshold_value=excluded.threshold_value,last_seen_at=excluded.last_seen_at,occurrences=scheduler_alerts.occurrences+CASE WHEN scheduler_alerts.state='open' THEN 0 ELSE 1 END,resolved_at=NULL").bind(key,a.lane,a.type,a.severity,a.value,a.threshold,now,now));statements.push(db.prepare("INSERT INTO scheduler_alert_events(alert_key,lane,alert_type,event_type,current_value,threshold_value,occurred_at) VALUES(?,?,?,?,?,?,?)").bind(key,a.lane,a.type,was?"updated":"opened",a.value,a.threshold,now));}
 for(const old of openRows){if(activeKeys.has(old.alert_key))continue;statements.push(db.prepare("UPDATE scheduler_alerts SET state='resolved',resolved_at=?,last_seen_at=? WHERE alert_key=? AND state='open'").bind(now,now,old.alert_key));statements.push(db.prepare("INSERT INTO scheduler_alert_events(alert_key,lane,alert_type,event_type,current_value,threshold_value,occurred_at) VALUES(?,?,?,'resolved',?,?,?)").bind(old.alert_key,old.lane,old.alert_type,old.current_value,old.threshold_value,now));}
 if(statements.length)await db.batch(statements);
 return {asOf:now,openAlerts:triggered.length,resolvedAlerts:openRows.filter(x=>!activeKeys.has(x.alert_key)).length,alerts:triggered};
}
export async function listSchedulerAlerts(db,{state="open",limit=100}={}){if(!["open","resolved","all"].includes(state))throw new TypeError("state is invalid");integer(limit,"limit",1,200);const r=await db.prepare("SELECT alert_key,lane,alert_type,severity,state,current_value,threshold_value,first_seen_at,last_seen_at,occurrences,resolved_at FROM scheduler_alerts WHERE (?='all' OR state=?) ORDER BY CASE severity WHEN 'critical' THEN 0 ELSE 1 END,last_seen_at DESC LIMIT ?").bind(state,state,limit).all();return (r.results||[]).map(x=>({alertKey:x.alert_key,lane:x.lane,type:x.alert_type,severity:x.severity,state:x.state,currentValue:Number(x.current_value),thresholdValue:Number(x.threshold_value),firstSeenAt:x.first_seen_at,lastSeenAt:x.last_seen_at,occurrences:Number(x.occurrences),resolvedAt:x.resolved_at}));}
export async function recordAcceptanceEvidence(db,input){
 if(!input||typeof input!=="object"||Array.isArray(input))throw new TypeError("input is invalid");
 const {prNumber,headSha,baseSha,pythonCiStatus,jsCiStatus,safetyGuardStatus,workbuddyStatus,workbuddyCommentId=null,checkedAt=Math.floor(Date.now()/1000),details={}}=input;
 integer(prNumber,"prNumber",1,10000000);if(!SHA.test(headSha||"")||!SHA.test(baseSha||""))throw new TypeError("commit SHA is invalid");
 for(const [n,v] of [["pythonCiStatus",pythonCiStatus],["jsCiStatus",jsCiStatus],["safetyGuardStatus",safetyGuardStatus]])if(!CI.has(v))throw new TypeError(n+" is invalid");
 if(!WB.has(workbuddyStatus))throw new TypeError("workbuddyStatus is invalid");nowValue(checkedAt);
 if(workbuddyCommentId!==null&&typeof workbuddyCommentId!=="string")throw new TypeError("workbuddyCommentId is invalid");
 if(!details||typeof details!=="object"||Array.isArray(details))throw new TypeError("details is invalid");
 const accepted=pythonCiStatus==="success"&&jsCiStatus==="success"&&safetyGuardStatus==="success"&&workbuddyStatus==="accepted";
 const finalStatus=accepted?"ACCEPT":workbuddyStatus==="rejected"?"REJECTED":"BLOCKED";
 const result=await db.prepare("INSERT INTO acceptance_evidence(pr_number,head_sha,base_sha,python_ci_status,js_ci_status,safety_guard_status,workbuddy_status,workbuddy_comment_id,checked_at,accepted_at,final_status,details_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(pr_number,head_sha) DO UPDATE SET base_sha=excluded.base_sha,python_ci_status=excluded.python_ci_status,js_ci_status=excluded.js_ci_status,safety_guard_status=excluded.safety_guard_status,workbuddy_status=excluded.workbuddy_status,workbuddy_comment_id=excluded.workbuddy_comment_id,checked_at=excluded.checked_at,accepted_at=excluded.accepted_at,final_status=excluded.final_status,details_json=excluded.details_json RETURNING id,final_status,accepted_at").bind(prNumber,headSha.toLowerCase(),baseSha.toLowerCase(),pythonCiStatus,jsCiStatus,safetyGuardStatus,workbuddyStatus,workbuddyCommentId,checkedAt,accepted?checkedAt:null,finalStatus,JSON.stringify(details)).first();
 return {id:result.id,prNumber,headSha:headSha.toLowerCase(),finalStatus,acceptedAt:result.accepted_at};
}
export async function listAcceptanceEvidence(db,{prNumber=null,limit=100}={}){if(prNumber!==null)integer(prNumber,"prNumber",1,10000000);integer(limit,"limit",1,200);const r=await db.prepare("SELECT pr_number,head_sha,base_sha,python_ci_status,js_ci_status,safety_guard_status,workbuddy_status,workbuddy_comment_id,checked_at,accepted_at,final_status FROM acceptance_evidence WHERE (? IS NULL OR pr_number=?) ORDER BY checked_at DESC,id DESC LIMIT ?").bind(prNumber,prNumber,limit).all();return (r.results||[]).map(x=>({prNumber:x.pr_number,headSha:x.head_sha,baseSha:x.base_sha,pythonCiStatus:x.python_ci_status,jsCiStatus:x.js_ci_status,safetyGuardStatus:x.safety_guard_status,workbuddyStatus:x.workbuddy_status,workbuddyCommentId:x.workbuddy_comment_id,checkedAt:x.checked_at,acceptedAt:x.accepted_at,finalStatus:x.final_status}));}
