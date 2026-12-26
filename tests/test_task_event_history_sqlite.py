from pathlib import Path
import sqlite3
import pytest
ROOT=Path(__file__).resolve().parents[1]
def test_task_event_history_is_monotonic_idempotent_and_append_only():
 db=sqlite3.connect(":memory:");db.row_factory=sqlite3.Row;db.execute("PRAGMA foreign_keys=ON")
 try:
  for name in ("0001_commercial_core.sql","0003_a2a_tasks.sql","0019_a2a_task_event_history.sql"):db.executescript((ROOT/"cloudflare"/"migrations"/name).read_text())
  db.execute("INSERT INTO tenants VALUES('t1','t1','Tenant','active','free',1,1)");db.execute("INSERT INTO agents(id,tenant_id,external_id,display_name,created_at,updated_at) VALUES('a1','t1','a1','Agent',1,1)")
  db.execute("INSERT INTO a2a_tasks(id,tenant_id,context_id,initiator_agent_id,idempotency_key,status,task_json,created_at,updated_at) VALUES('task1','t1','ctx','a1','key','submitted','{}',1,1)")
  sql="INSERT OR IGNORE INTO a2a_task_events VALUES(?,?,?,?,?,?,?,?,?,?,?,?)"
  assert db.execute(sql,("e1","t1","task1",1,"req1","submitted",None,"submitted","{}","a"*64,10,11)).rowcount==1
  assert db.execute(sql,("e2","t1","task1",1,"req1","submitted",None,"submitted","{}","a"*64,10,11)).rowcount==0
  assert db.execute(sql,("e3","t1","task1",2,"req2","claimed","submitted","working","{}","b"*64,12,13)).rowcount==1
  assert db.execute("SELECT MAX(sequence_no) FROM a2a_task_events WHERE tenant_id='t1' AND task_id='task1'").fetchone()[0]==2
  with pytest.raises(sqlite3.IntegrityError):db.execute("UPDATE a2a_task_events SET to_status='failed' WHERE id='e1'")
  with pytest.raises(sqlite3.IntegrityError):db.execute("DELETE FROM a2a_task_events WHERE id='e1'")
  with pytest.raises(sqlite3.IntegrityError):db.execute(sql,("e4","t2","task1",3,"req3","failed","working","failed","{}","c"*64,14,15))
  assert db.execute("PRAGMA foreign_key_check").fetchall()==[]
 finally:db.close()
