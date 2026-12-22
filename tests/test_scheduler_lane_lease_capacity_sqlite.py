import sqlite3
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def db():
 c=sqlite3.connect(":memory:")
 for n in ("0011_unified_automation_scheduler.sql","0012_scheduler_observability.sql"):c.executescript((ROOT/"cloudflare"/"migrations"/n).read_text())
 return c
def add(c,i,lane,updated,expiry):
 c.execute("""INSERT INTO automation_tasks(id,task_key,lane,title,status,priority,dependency_keys_json,payload_json,max_attempts,attempt_count,available_at,lease_owner,lease_token,lease_expires_at,created_at,updated_at) VALUES(?,?,?,'probe','leased',50,'[]','{}',3,1,1,'worker','aabb',?,?,?)""",(i,"K-"+i,lane,expiry,1,updated))
def test_lane_lease_capacity_aggregates_active_and_expired_without_tokens():
 c=db();add(c,"a","agent_interconnect",950,1100);add(c,"b","agent_interconnect",900,990);add(c,"c","billing_operations",980,1200)
 rows=c.execute("""SELECT lane,COUNT(*),SUM(CASE WHEN lease_expires_at>? THEN 1 ELSE 0 END),SUM(CASE WHEN lease_expires_at<=? THEN 1 ELSE 0 END),AVG(MAX(0,?-updated_at)),MAX(MAX(0,?-updated_at)),MIN(CASE WHEN lease_expires_at>? THEN lease_expires_at END),MAX(lease_expires_at) FROM automation_tasks WHERE status='leased' GROUP BY lane ORDER BY lane""",(1000,1000,1000,1000,1000)).fetchall()
 assert rows==[("agent_interconnect",2,1,1,75.0,100,1100,1100),("billing_operations",1,1,0,20.0,20,1200,1200)]
