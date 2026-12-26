from pathlib import Path
import sqlite3
import pytest
ROOT=Path(__file__).resolve().parents[1]
def test_message_receipts_are_idempotent_and_tenant_scoped():
 db=sqlite3.connect(":memory:");db.row_factory=sqlite3.Row;db.execute("PRAGMA foreign_keys=ON")
 try:
  for name in ("0001_commercial_core.sql","0015_message_delivery_receipts.sql"):db.executescript((ROOT/"cloudflare"/"migrations"/name).read_text())
  db.execute("INSERT INTO tenants VALUES('t1','t1','Tenant 1','active','free',1,1)");db.execute("INSERT INTO tenants VALUES('t2','t2','Tenant 2','active','free',1,1)")
  db.execute("INSERT INTO agents(id,tenant_id,external_id,display_name,created_at,updated_at) VALUES('a1','t1','a1','Agent 1',1,1)")
  db.execute("INSERT INTO agents(id,tenant_id,external_id,display_name,created_at,updated_at) VALUES('a2','t2','a2','Agent 2',1,1)")
  db.execute("INSERT INTO messages(id,tenant_id,conversation_id,sender_agent_id,idempotency_key,payload_json,status,created_at,updated_at) VALUES('m1','t1','c1','a1','k1','{}','queued',1,1)")
  db.execute("INSERT INTO messages(id,tenant_id,conversation_id,sender_agent_id,idempotency_key,payload_json,status,created_at,updated_at) VALUES('m2','t2','c2','a2','k2','{}','queued',1,1)")
  sql="INSERT OR IGNORE INTO message_delivery_receipts VALUES(?,?,?,?,?,?,?,?)";row=("id1","t1","m1","r1","delivered","a"*64,10,11)
  assert db.execute(sql,row).rowcount==1;assert db.execute(sql,row).rowcount==0
  assert db.execute(sql,("id2","t1","m1","r1","failed","b"*64,10,11)).rowcount==0
  db.execute("UPDATE messages SET status='delivered',updated_at=11 WHERE tenant_id='t1' AND id='m1' AND EXISTS(SELECT 1 FROM message_delivery_receipts WHERE tenant_id='t1' AND message_id='m1' AND receipt_id='r1' AND payload_digest=?)",("a"*64,))
  assert db.execute("SELECT status FROM messages WHERE id='m1'").fetchone()[0]=="delivered"
  assert db.execute(sql,("id3","t2","m2","r2","read","c"*64,10,11)).rowcount==1
  assert db.execute("SELECT COUNT(*) FROM message_delivery_receipts WHERE tenant_id='t1' AND receipt_id='r2'").fetchone()[0]==0
  with pytest.raises(sqlite3.IntegrityError):db.execute(sql,("id4","t2","m1","r3","read","d"*64,10,11))
  assert db.execute("PRAGMA foreign_key_check").fetchall()==[]
 finally:db.close()

def test_conflicting_receipt_status_cannot_advance_message_projection():
 db=sqlite3.connect(":memory:");db.row_factory=sqlite3.Row;db.execute("PRAGMA foreign_keys=ON")
 try:
  for name in ("0001_commercial_core.sql","0015_message_delivery_receipts.sql"):db.executescript((ROOT/"cloudflare"/"migrations"/name).read_text())
  db.execute("INSERT INTO tenants VALUES('t1','t1','Tenant 1','active','free',1,1)")
  db.execute("INSERT INTO agents(id,tenant_id,external_id,display_name,created_at,updated_at) VALUES('a1','t1','a1','Agent 1',1,1)")
  db.execute("INSERT INTO messages(id,tenant_id,conversation_id,sender_agent_id,idempotency_key,payload_json,status,created_at,updated_at) VALUES('m1','t1','c1','a1','k1','{}','queued',1,1)")
  db.execute("INSERT INTO message_delivery_receipts VALUES('id1','t1','m1','r1','read',?,10,11)",("a"*64,))
  projection=("UPDATE messages SET status=CASE WHEN ?='delivered' AND status IN ('accepted','queued') THEN 'delivered' "
              "WHEN ?='failed' AND status IN ('accepted','queued') THEN 'failed' ELSE status END,updated_at=MAX(updated_at,?) "
              "WHERE tenant_id=? AND id=? AND EXISTS(SELECT 1 FROM message_delivery_receipts "
              "WHERE tenant_id=? AND message_id=? AND receipt_id=? AND payload_digest=? AND status=?)")
  changed=db.execute(projection,("failed","failed",12,"t1","m1","t1","m1","r1","a"*64,"failed")).rowcount
  assert changed==0
  assert tuple(db.execute("SELECT status,updated_at FROM messages WHERE tenant_id='t1' AND id='m1'").fetchone())==("queued",1)
  assert db.execute("SELECT status FROM message_delivery_receipts WHERE tenant_id='t1' AND receipt_id='r1'").fetchone()[0]=="read"
  assert db.execute("PRAGMA foreign_key_check").fetchall()==[]
 finally:db.close()
