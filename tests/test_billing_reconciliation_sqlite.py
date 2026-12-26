from pathlib import Path
import sqlite3
import pytest
ROOT=Path(__file__).resolve().parents[1]
def test_billing_reconciliation_is_idempotent_tenant_scoped_and_immutable():
 db=sqlite3.connect(":memory:");db.row_factory=sqlite3.Row;db.execute("PRAGMA foreign_keys=ON")
 try:
  for name in ("0001_commercial_core.sql","0021_billing_reconciliation.sql"):db.executescript((ROOT/"cloudflare"/"migrations"/name).read_text())
  db.execute("INSERT INTO tenants VALUES('t1','t1','Tenant','active','free',1,1)")
  db.execute("INSERT INTO billing_reconciliation_runs VALUES('r1','t1','stripe',10,20,?,'running',0,0,0,11,NULL)",("a"*64,))
  item="INSERT OR IGNORE INTO billing_reconciliation_items VALUES(?,?,?,?,?,?,?,?,?,?,?)"
  row=("i1","t1","r1","inv1","USD",100,120,20,"variance","b"*64,12)
  assert db.execute(item,row).rowcount==1;assert db.execute(item,row).rowcount==0
  assert db.execute(item,("i2","t1","r1","inv2","USD",100,100,0,"matched","c"*64,13)).rowcount==1
  db.execute("UPDATE billing_reconciliation_runs SET status='completed',matched_count=1,variance_count=1,completed_at=20 WHERE tenant_id='t1' AND id='r1' AND status='running'")
  assert tuple(db.execute("SELECT status,matched_count,variance_count FROM billing_reconciliation_runs WHERE id='r1'").fetchone())==("completed",1,1)
  with pytest.raises(sqlite3.IntegrityError):db.execute("UPDATE billing_reconciliation_items SET outcome='matched' WHERE id='i1'")
  with pytest.raises(sqlite3.IntegrityError):db.execute("DELETE FROM billing_reconciliation_items WHERE id='i1'")
  assert db.execute("PRAGMA foreign_key_check").fetchall()==[]
 finally:db.close()
