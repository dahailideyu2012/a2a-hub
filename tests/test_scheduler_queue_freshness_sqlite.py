import sqlite3
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def db():
 c=sqlite3.connect(":memory:")
 for n in ("0011_unified_automation_scheduler.sql","0012_scheduler_observability.sql"): c.executescript((ROOT/"cloudflare"/"migrations"/n).read_text())
 return c
def test_queue_freshness_stale_ready_and_overdue_lease_counts():
 c=db()
 c.execute("DELETE FROM automation_tasks WHERE task_key LIKE 'LANE-%'")
 def add(i,key,lane,status,available,owner=None,token=None,expiry=None):
  c.execute("""INSERT INTO automation_tasks(id,task_key,lane,title,status,priority,dependency_keys_json,payload_json,attempt_count,max_attempts,available_at,lease_owner,lease_token,lease_expires_at,created_at,updated_at) VALUES(?,?,?,'probe',?,50,'[]','{}',0,3,?,?,?,?,?,?)""",(i,key,lane,status,available,owner,token,expiry,available,available))
 add("r1","READY-1","agent_interconnect","ready",100);add("r2","READY-2","agent_interconnect","ready",800);add("l1","LEASE-1","security_permissions","leased",100,"runner","secret-token",900)
 rows=c.execute("""SELECT lane,status,COUNT(*),MIN(CASE WHEN status='ready' THEN available_at END),SUM(CASE WHEN status='ready' AND available_at<=? THEN 1 ELSE 0 END),SUM(CASE WHEN status='leased' AND lease_expires_at<=? THEN 1 ELSE 0 END) FROM automation_tasks GROUP BY lane,status ORDER BY lane,status LIMIT 30""",(700,1000)).fetchall()
 ready=next(x for x in rows if x[1]=="ready");leased=next(x for x in rows if x[1]=="leased")
 assert ready[2:]==(2,100,1,0);assert leased[2]==1 and leased[5]==1;assert "secret-token" not in str(rows)
