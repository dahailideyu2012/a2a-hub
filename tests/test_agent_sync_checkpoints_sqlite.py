from pathlib import Path
import sqlite3
import pytest
ROOT=Path(__file__).resolve().parents[1]
def test_agent_sync_checkpoint_lease_and_revision_are_tenant_fenced():
 db=sqlite3.connect(":memory:");db.row_factory=sqlite3.Row;db.execute("PRAGMA foreign_keys=ON")
 try:
  for name in ("0001_commercial_core.sql","0018_agent_sync_checkpoints.sql"):db.executescript((ROOT/"cloudflare"/"migrations"/name).read_text())
  db.execute("INSERT INTO tenants VALUES('t1','t1','Tenant','active','free',1,1)");db.execute("INSERT INTO agents(id,tenant_id,external_id,display_name,created_at,updated_at) VALUES('a1','t1','a1','Agent',1,1)")
  db.execute("INSERT INTO agent_sync_checkpoints(tenant_id,agent_id,next_poll_at,updated_at) VALUES('t1','a1',0,1)")
  claim="UPDATE agent_sync_checkpoints SET lease_token=?,lease_until=?,updated_at=? WHERE tenant_id=? AND agent_id=? AND next_poll_at<=? AND (lease_until IS NULL OR lease_until<=?)"
  assert db.execute(claim,("a"*32,160,100,"t1","a1",100,100)).rowcount==1
  assert db.execute(claim,("b"*32,161,101,"t1","a1",101,101)).rowcount==0
  complete="UPDATE agent_sync_checkpoints SET remote_revision=?,lease_token=NULL,lease_until=NULL,last_success_at=? WHERE tenant_id=? AND agent_id=? AND lease_token=? AND lease_until>? AND (remote_revision IS NULL OR remote_revision<=?)"
  assert db.execute(complete,(4,120,"t1","a1","b"*32,120,4)).rowcount==0
  assert db.execute(complete,(4,120,"t1","a1","a"*32,120,4)).rowcount==1
  assert db.execute("SELECT remote_revision,lease_token FROM agent_sync_checkpoints WHERE tenant_id='t1' AND agent_id='a1'").fetchone()["remote_revision"]==4
  with pytest.raises(sqlite3.IntegrityError):db.execute("INSERT INTO agent_sync_checkpoints(tenant_id,agent_id,updated_at) VALUES('t1','missing',1)")
  assert db.execute("PRAGMA foreign_key_check").fetchall()==[]
 finally:db.close()
