import sqlite3
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def db():
 c=sqlite3.connect(":memory:")
 for n in ("0011_unified_automation_scheduler.sql","0012_scheduler_observability.sql"):c.executescript((ROOT/"cloudflare"/"migrations"/n).read_text())
 return c
def task(c,i,lane):
 c.execute("""INSERT INTO automation_tasks(id,task_key,lane,title,status,priority,dependency_keys_json,payload_json,max_attempts,attempt_count,available_at,created_at,updated_at) VALUES(?,?,?,'probe','failed',50,'[]','{}',3,2,1,1,1)""",(i,"K-"+i,lane))
def test_lease_expiry_outcomes_query_uses_attempt_history_and_window():
 c=db();task(c,"a","quality_infrastructure");task(c,"b","quality_infrastructure");task(c,"c","platform_operations")
 c.executemany("""INSERT INTO automation_task_attempts(task_id,task_key,lane,attempt_no,outcome,started_at,finished_at) VALUES(?,?,?,?,?,?,?)""",[
 ("a","K-a","quality_infrastructure",1,"lease_expired",10,30),
 ("b","K-b","quality_infrastructure",1,"retry_scheduled",20,50),
 ("c","K-c","platform_operations",1,"terminal_failure",5,90),
 ])
 rows=c.execute("""SELECT lane,COUNT(*),SUM(CASE WHEN outcome='lease_expired' THEN 1 ELSE 0 END),SUM(CASE WHEN outcome='retry_scheduled' THEN 1 ELSE 0 END),SUM(CASE WHEN outcome='terminal_failure' THEN 1 ELSE 0 END),AVG(MAX(0,finished_at-started_at)),MAX(MAX(0,finished_at-started_at)) FROM automation_task_attempts WHERE outcome IN ('lease_expired','retry_scheduled','terminal_failure') AND finished_at>=? AND finished_at<? GROUP BY lane ORDER BY lane""",(0,100)).fetchall()
 assert rows==[("platform_operations",1,0,0,1,85.0,85),("quality_infrastructure",2,1,1,0,25.0,30)]
