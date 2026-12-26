from pathlib import Path
import sqlite3
ROOT=Path(__file__).resolve().parents[1]
def test_message_receipts_are_idempotent_and_tenant_scoped():
 db=sqlite3.connect(":memory:");db.row_factory=sqlite3.Row;db.execute("PRAGMA foreign_keys=ON")
 try:
  for name in ("0001_commercial_core.sql","0015_message_delivery_receipts.sql"):db.executescript((ROOT/"cloudflare"/"migrations"/name).read_text())
  db.execute("INSERT INTO tenants VALUES('t1','t1','Tenant','active','free',1,1)");db.execute("INSERT INTO agents(id,tenant_id,external_id,display_name,created_at,updated_at) VALUES('a1','t1','a1','Agent',1,1)")
  db.execute("INSERT INTO messages(id,tenant_id,conversation_id,sender_agent_id,idempotency_key,payload_json,status,created_at,updated_at) VALUES('m1','t1','c1','a1','k1','{}','queued',1,1)")
  sql="INSERT INTO message_delivery_receipts VALUES(?,?,?,?,?,?,?,?)";row=("id1","t1","m1","r1","delivered","a"*64,10,11)
  assert db.execute(sql,row).rowcount==1;assert db.execute(sql,row).rowcount==0
  assert db.execute(sql,("id2","t1","m1","r1","failed","b"*64,10,11)).rowcount==0
  db.execute("UPDATE messages SET status='delivered',updated_at=11 WHERE tenant_id='t1' AND id='m1' AND EXISTS(SELECT 1 FROM message_delivery_receipts WHERE tenant_id='t1' AND message_id='m1' AND receipt_id='r1' AND payload_digest=?)",("a"*64,))
  assert db.execute("SELECT status FROM messages WHERE id='m1'").fetchone()[0]=="delivered"
  assert db.execute(sql,("id3","t2","m1","r2","read","c"*64,10,11)).rowcount==0
  assert db.execute("PRAGMA foreign_key_check").fetchall()==[]
 finally:db.close()
