from pathlib import Path
import sqlite3
ROOT=Path(__file__).resolve().parents[1]
def test_conversation_sequence_allocation_is_atomic_and_unique_per_tenant():
 db=sqlite3.connect(":memory:");db.row_factory=sqlite3.Row;db.execute("PRAGMA foreign_keys=ON")
 try:
  for name in ("0001_commercial_core.sql","0020_message_conversation_sequences.sql"):db.executescript((ROOT/"cloudflare"/"migrations"/name).read_text())
  db.execute("INSERT INTO tenants VALUES('t1','t1','Tenant','active','free',1,1)");db.execute("INSERT INTO agents(id,tenant_id,external_id,display_name,created_at,updated_at) VALUES('a1','t1','a1','Agent',1,1)")
  for mid,key in (("m1","k1"),("m2","k2")):db.execute("INSERT INTO messages(id,tenant_id,conversation_id,sender_agent_id,idempotency_key,payload_json,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1)",(mid,"t1","c1","a1",key,"{}"))
  db.execute("INSERT INTO conversation_sequence_counters VALUES('t1','c1',0,1)")
  alloc="INSERT INTO message_sequence_allocations(tenant_id,conversation_id,message_id,sequence_no,allocated_at) SELECT m.tenant_id,m.conversation_id,m.id,c.last_sequence+1,? FROM messages m JOIN conversation_sequence_counters c ON c.tenant_id=m.tenant_id AND c.conversation_id=m.conversation_id WHERE m.tenant_id=? AND m.id=? AND m.conversation_sequence IS NULL ON CONFLICT(tenant_id,message_id) DO NOTHING"
  assert db.execute(alloc,(10,"t1","m1")).rowcount==1
  db.execute("UPDATE conversation_sequence_counters SET last_sequence=(SELECT sequence_no FROM message_sequence_allocations WHERE tenant_id='t1' AND message_id='m1') WHERE tenant_id='t1' AND conversation_id='c1'")
  db.execute("UPDATE messages SET conversation_sequence=(SELECT sequence_no FROM message_sequence_allocations WHERE tenant_id='t1' AND message_id='m1') WHERE tenant_id='t1' AND id='m1'")
  assert db.execute(alloc,(11,"t1","m1")).rowcount==0
  assert db.execute(alloc,(12,"t1","m2")).rowcount==1
  db.execute("UPDATE conversation_sequence_counters SET last_sequence=2 WHERE tenant_id='t1' AND conversation_id='c1'")
  db.execute("UPDATE messages SET conversation_sequence=2 WHERE tenant_id='t1' AND id='m2'")
  assert [x[0] for x in db.execute("SELECT conversation_sequence FROM messages WHERE tenant_id='t1' AND conversation_id='c1' ORDER BY conversation_sequence")]==[1,2]
  assert db.execute("PRAGMA foreign_key_check").fetchall()==[]
 finally:db.close()
