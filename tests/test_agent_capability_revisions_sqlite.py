from pathlib import Path
import sqlite3
import json
import re
import pytest
ROOT=Path(__file__).resolve().parents[1]
def test_capability_revision_persistence_is_monotonic_idempotent_and_tenant_scoped():
 db=sqlite3.connect(":memory:");db.row_factory=sqlite3.Row;db.execute("PRAGMA foreign_keys=ON")
 try:
  for name in ("0001_commercial_core.sql","0013_agent_capability_revisions.sql"):db.executescript((ROOT/"cloudflare"/"migrations"/name).read_text())
  db.execute("INSERT INTO tenants VALUES('t1','t1','Tenant 1','active','free',1,1)")
  db.execute("INSERT INTO tenants VALUES('t2','t2','Tenant 2','active','free',1,1)")
  db.execute("INSERT INTO agents(id,tenant_id,external_id,display_name,created_at,updated_at) VALUES('a1','t1','remote','Remote',1,1)")
  db.execute("INSERT INTO agents(id,tenant_id,external_id,display_name,created_at,updated_at) VALUES('a2','t2','remote','Remote 2',1,1)")
  insert="INSERT OR IGNORE INTO agent_capability_revisions VALUES(?,?,?,?,?,?,?,?)"
  row=("t1","a1",1,"a"*64,'{"chat":true}',10,100,20)
  assert db.execute(insert,row).rowcount==1
  assert db.execute(insert,row).rowcount==0
  assert db.execute(insert,("t1","a1",1,"b"*64,'{"chat":false}',10,100,20)).rowcount==0
  assert db.execute(insert,("t1","a1",2,"c"*64,'{"chat":true,"code":true}',20,120,30)).rowcount==1
  assert db.execute(insert,("t2","a2",3,"d"*64,'{}',20,120,30)).rowcount==1
  assert db.execute("SELECT COUNT(*) FROM agent_capability_revisions WHERE tenant_id='t1' AND agent_id='a2'").fetchone()[0]==0
  assert db.execute("SELECT COUNT(*) FROM agent_capability_revisions WHERE tenant_id='t2' AND agent_id='a1'").fetchone()[0]==0
  assert db.execute("SELECT revision FROM agent_capability_revisions WHERE tenant_id='t1' AND agent_id='a1' ORDER BY revision DESC").fetchone()[0]==2
  with pytest.raises(sqlite3.IntegrityError):db.execute(insert,("t2","a1",4,"e"*64,'{}',30,130,40))
  with pytest.raises(sqlite3.IntegrityError):db.execute(insert,("t1","missing",1,"f"*64,'{}',1,2,1))
  assert db.execute("PRAGMA foreign_key_check").fetchall()==[]
 finally:db.close()

def test_rejected_capability_replay_and_disabled_agent_never_change_projection():
 db=sqlite3.connect(":memory:");db.row_factory=sqlite3.Row;db.execute("PRAGMA foreign_keys=ON")
 try:
  for name in ("0001_commercial_core.sql","0013_agent_capability_revisions.sql"):db.executescript((ROOT/"cloudflare"/"migrations"/name).read_text())
  db.execute("INSERT INTO tenants VALUES('t1','t1','Tenant 1','active','free',1,1)")
  db.execute("INSERT INTO agents(id,tenant_id,external_id,display_name,status,created_at,updated_at) VALUES('a1','t1','remote','Remote','active',1,1)")
  source=(ROOT/"cloudflare"/"agent-capability-store.js").read_text()
  match=re.search(r'const UPDATE_CURRENT = ("(?:\\.|[^"\\])*")',source)
  assert match
  update=json.loads(match.group(1))
  original='{"chat":true}'
  db.execute("INSERT INTO agent_capability_revisions VALUES(?,?,?,?,?,?,?,?)",("t1","a1",1,"a"*64,original,10,100,20))
  args=(original,20,"t1","a1","t1","a1",1,"a"*64,original,"t1","a1",1)
  assert db.execute(update,args).rowcount==1
  before=db.execute("SELECT capabilities_json FROM agents WHERE id='a1'").fetchone()[0]
  conflicting='{"chat":false}'
  conflict_args=(conflicting,21,"t1","a1","t1","a1",1,"a"*64,conflicting,"t1","a1",1)
  assert db.execute(update,conflict_args).rowcount==0
  assert db.execute("SELECT capabilities_json FROM agents WHERE id='a1'").fetchone()[0]==before
  db.execute("UPDATE agents SET status='disabled' WHERE id='a1'")
  disabled_args=('{"chat":true,"code":true}',22,"t1","a1","t1","a1",1,"a"*64,original,"t1","a1",1)
  assert db.execute(update,disabled_args).rowcount==0
  assert db.execute("SELECT capabilities_json FROM agents WHERE id='a1'").fetchone()[0]==before
 finally:db.close()
