from pathlib import Path
import sqlite3
ROOT=Path(__file__).resolve().parents[1]
def test_quota_reservation_consumption_and_ledger_are_tenant_scoped_and_immutable():
 db=sqlite3.connect(":memory:");db.row_factory=sqlite3.Row;db.execute("PRAGMA foreign_keys=ON")
 try:
  for name in ("0001_commercial_core.sql","0016_billing_quota_reservations.sql"):db.executescript((ROOT/"cloudflare"/"migrations"/name).read_text())
  db.execute("INSERT INTO tenants VALUES('t1','t1','Tenant','active','free',1,1)");db.execute("INSERT INTO billing_quota_buckets VALUES('t1',100,200,10,0,0,120)")
  db.execute("INSERT INTO billing_quota_reservations VALUES('r1','t1','req1',100,3,'reserved',120,120)")
  assert db.execute("UPDATE billing_quota_buckets SET reserved_units=reserved_units+3 WHERE tenant_id='t1' AND period_start=100 AND reserved_units+consumed_units+3<=included_units").rowcount==1
  assert db.execute("INSERT INTO billing_quota_reservations VALUES('r2','t1','req1',100,3,'reserved',120,120)").rowcount==0
  assert db.execute("INSERT INTO billing_quota_reservations VALUES('r3','t1','req2',100,8,'reserved',120,120)").rowcount==1
  assert db.execute("UPDATE billing_quota_buckets SET reserved_units=reserved_units+8 WHERE tenant_id='t1' AND period_start=100 AND reserved_units+consumed_units+8<=included_units").rowcount==0
  db.execute("UPDATE billing_quota_reservations SET status='consumed',updated_at=130 WHERE tenant_id='t1' AND request_key='req1' AND status='reserved'")
  db.execute("UPDATE billing_quota_buckets SET reserved_units=reserved_units-3,consumed_units=consumed_units+3,updated_at=130 WHERE tenant_id='t1' AND period_start=100 AND reserved_units>=3")
  db.execute("INSERT INTO billing_usage_ledger VALUES('l1','t1','req1','consumed',3,100,200,?,130,130)",("a"*64,))
  assert tuple(db.execute("SELECT reserved_units,consumed_units FROM billing_quota_buckets").fetchone())==(0,3)
  with __import__('pytest').raises(sqlite3.IntegrityError):db.execute("UPDATE billing_usage_ledger SET units=4 WHERE id='l1'")
  with __import__('pytest').raises(sqlite3.IntegrityError):db.execute("DELETE FROM billing_usage_ledger WHERE id='l1'")
  assert db.execute("PRAGMA foreign_key_check").fetchall()==[]
 finally:db.close()
