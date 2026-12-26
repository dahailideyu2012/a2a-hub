from pathlib import Path
import sqlite3
ROOT=Path(__file__).resolve().parents[1]
def test_generation_fenced_task_claim_renew_complete_and_recovery():
 db=sqlite3.connect(":memory:");db.row_factory=sqlite3.Row;db.execute("PRAGMA foreign_keys=ON")
 try:
  for name in ("0001_commercial_core.sql","0002_delivery_outbox.sql","0003_a2a_tasks.sql","0004_task_outbox.sql","0007_task_execution_leases.sql","0014_task_execution_lease_fencing.sql"):db.executescript((ROOT/"cloudflare"/"migrations"/name).read_text())
  db.execute("INSERT INTO tenants VALUES('t1','t1','Tenant','active','free',1,1)");db.execute("INSERT INTO agents(id,tenant_id,external_id,display_name,created_at,updated_at) VALUES('a1','t1','a1','Agent',1,1)")
  db.execute("INSERT INTO a2a_tasks(id,tenant_id,context_id,initiator_agent_id,idempotency_key,status,task_json,created_at,updated_at) VALUES('task1','t1','ctx','a1','key','submitted','{}',1,1)")
  db.execute("INSERT INTO task_outbox(id,tenant_id,task_id,payload_json,next_attempt_at,created_at,updated_at) VALUES('o1','t1','task1','{}',1,1,1)")
  claim="UPDATE a2a_tasks SET status='working',execution_attempts=execution_attempts+1,execution_lease_generation=execution_lease_generation+1,execution_lease_token=?,execution_lease_max_until=MIN(COALESCE(task_deadline_at,?),?),execution_lease_until=MIN(?,MIN(COALESCE(task_deadline_at,?),?)),updated_at=? WHERE tenant_id=? AND id=? AND execution_attempts<execution_max_attempts AND (task_deadline_at IS NULL OR task_deadline_at>?) AND (status='submitted' OR (status='working' AND execution_lease_until<=?)) RETURNING execution_lease_generation,execution_lease_token,execution_lease_until"
  args=("a"*32,1000,1000,160,1000,1000,100,"t1","task1",100,100)
  first=db.execute(claim,args).fetchone();assert first and first["execution_lease_generation"]==1
  assert db.execute(claim,("b"*32,1000,1000,160,1000,1000,101,"t1","task1",101,101)).fetchone() is None
  renew="UPDATE a2a_tasks SET execution_lease_until=MIN(?,execution_lease_max_until),updated_at=? WHERE tenant_id=? AND id=? AND status='working' AND execution_lease_token=? AND execution_lease_generation=? AND execution_lease_until>? AND execution_lease_max_until>? AND (task_deadline_at IS NULL OR task_deadline_at>?) AND MIN(?,execution_lease_max_until)>execution_lease_until RETURNING execution_lease_until"
  assert db.execute(renew,(220,110,"t1","task1","a"*32,1,110,110,110,220)).fetchone()[0]==220
  finish="UPDATE a2a_tasks SET status='completed',result_json='{}',execution_lease_until=NULL,execution_lease_token=NULL WHERE tenant_id=? AND id=? AND status='working' AND execution_lease_token=? AND execution_lease_generation=? AND execution_lease_until>?"
  assert db.execute(finish,("t1","task1","b"*32,1,120)).rowcount==0
  assert db.execute(finish,("t1","task1","a"*32,1,120)).rowcount==1
  assert db.execute("PRAGMA foreign_key_check").fetchall()==[]
 finally:db.close()
