from pathlib import Path
import json
import re
import sqlite3
ROOT=Path(__file__).resolve().parents[1]
def literal(source,marker):
 i=source.index(marker);q=source.index('"',i+len(marker));m=re.match(r'"(?:\\.|[^"\\])*"',source[q:]);assert m;return json.loads(m.group(0))
def test_agent_task_message_billing_e2e_persists_exact_production_sql():
 db=sqlite3.connect(":memory:");db.row_factory=sqlite3.Row;db.execute("PRAGMA foreign_keys=ON")
 try:
  for name in ("0001_commercial_core.sql","0002_delivery_outbox.sql","0003_a2a_tasks.sql","0004_task_outbox.sql","0005_api_rate_limits.sql","0006_outbox_lease_fencing.sql","0007_task_execution_leases.sql","0014_task_execution_lease_fencing.sql"):db.executescript((ROOT/"cloudflare"/"migrations"/name).read_text())
  now=1764547200
  db.execute("INSERT INTO tenants VALUES('t1','t1','Tenant','active','free',?,?)",(now,now))
  for aid in ("initiator","worker"):db.execute("INSERT INTO agents(id,tenant_id,external_id,display_name,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",(aid,"t1",aid,aid,"active",now,now))
  db.execute("INSERT INTO a2a_tasks(id,tenant_id,context_id,initiator_agent_id,target_agent_id,idempotency_key,status,task_json,created_at,updated_at,execution_attempts,execution_lease_generation,execution_lease_until,execution_lease_token) VALUES('task1','t1','ctx1','initiator','worker','submit-key','working','{}',?,?,1,1,?,?)",(now,now,now+120,"a"*32))
  db.execute("INSERT INTO usage_events(id,tenant_id,event_type,units,request_id,occurred_at) VALUES('u-submit','t1','task.submitted',1,'task:submit-key',?)",(now,))
  usage_src=(ROOT/"cloudflare"/"usage-metering.js").read_text()
  usage_sql=literal(usage_src,"const reservationSql = ")
  guard=literal(usage_src,"const TASK_LEASE_GUARD_SQL = ")
  usage_sql=usage_sql.replace(" ON CONFLICT(tenant_id,request_id)",guard+" ON CONFLICT(tenant_id,request_id)")
  assert db.execute(usage_sql,("u-stale",None,"worker","agent.execution",1,"agent-execution:task1:stale",now,"t1",now,1,1000,"t1","task1","b"*32,1,now)).rowcount==0
  db.execute(usage_sql,("u-exec",None,"worker","agent.execution",1,"agent-execution:task1:1",now,"t1",now,1,1000,"t1","task1","a"*32,1,now))
  assert db.execute("SELECT COUNT(*) FROM usage_events WHERE tenant_id='t1' AND request_id='agent-execution:task1:1'").fetchone()[0]==1
  bridge=(ROOT/"cloudflare"/"task-result-bridge.js").read_text()
  complete=literal(bridge,"export const COMPLETE_TASK_SQL = ")
  message=literal(bridge,"export const INSERT_TASK_RESULT_MESSAGE_SQL = ")
  outbox=literal(bridge,"export const INSERT_TASK_RESULT_OUTBOX_SQL = ")
  result='{"answer":42}';payload=json.dumps({"type":"a2a.task.result.v1","taskId":"task1","status":"completed","resultDigest":"a"*64,"resultUrl":"/v1/a2a/tasks/task1"},separators=(",",":"))
  db.commit()
  db.execute("BEGIN IMMEDIATE")
  assert db.execute(complete,(result,now+1,now+1,"t1","task1","a"*32,1,now+1,"t1","agent-execution:task1:1","worker")).rowcount==1
  assert db.execute(message,("m-result","task-result:task1",payload,now+1,now+1,"t1","task1",result,"agent-execution:task1:1")).rowcount==1
  delivery=json.dumps({"messageId":"m-result","tenantId":"t1","conversationId":"ctx1","senderAgentId":"worker","recipientAgentId":"initiator","payload":json.loads(payload)},separators=(",",":"))
  assert db.execute(outbox,("o-result",delivery,now+1,now+1,now+1,"t1","task-result:task1",payload,"ctx1","worker","initiator")).rowcount==1
  db.commit()
  task=db.execute("SELECT status,result_json FROM a2a_tasks WHERE tenant_id='t1' AND id='task1'").fetchone()
  msg=db.execute("SELECT status,sender_agent_id,recipient_agent_id FROM messages WHERE tenant_id='t1' AND idempotency_key='task-result:task1'").fetchone()
  out=db.execute("SELECT status,message_id FROM delivery_outbox WHERE tenant_id='t1' AND message_id='m-result'").fetchone()
  assert tuple(task)==("completed",result);assert tuple(msg)==("queued","worker","initiator");assert tuple(out)==("pending","m-result")
  db.execute("UPDATE messages SET status='delivered',updated_at=? WHERE tenant_id='t1' AND id='m-result' AND status='queued'",(now+2,))
  db.execute("UPDATE delivery_outbox SET status='dispatched',updated_at=? WHERE tenant_id='t1' AND message_id='m-result' AND status='pending'",(now+2,))
  assert db.execute("SELECT status FROM messages WHERE id='m-result'").fetchone()[0]=="delivered"
  assert db.execute("SELECT status FROM delivery_outbox WHERE message_id='m-result'").fetchone()[0]=="dispatched"
  events=db.execute("SELECT event_type,request_id FROM usage_events WHERE tenant_id='t1' ORDER BY request_id").fetchall()
  assert {(x["event_type"],x["request_id"]) for x in events}=={("task.submitted","task:submit-key"),("agent.execution","agent-execution:task1:1")}
  assert db.execute("PRAGMA foreign_key_check").fetchall()==[]
 finally:
  if db.in_transaction:db.rollback()
  db.close()
