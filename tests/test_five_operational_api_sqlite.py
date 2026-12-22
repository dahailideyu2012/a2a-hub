"""True SQLite integration probes for the five operational service APIs."""
from pathlib import Path
import sqlite3

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "cloudflare" / "migrations"


def database():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    for name in (
        "0001_commercial_core.sql", "0002_delivery_outbox.sql",
        "0003_a2a_tasks.sql", "0004_task_outbox.sql",
        "0005_api_rate_limits.sql", "0006_outbox_lease_fencing.sql",
        "0007_task_execution_leases.sql", "0008_audit_events.sql",
        "0009_subscription_billing.sql", "0010_subscription_events.sql",
        "0011_unified_automation_scheduler.sql",
    ):
        db.executescript((MIGRATIONS / name).read_text(encoding="utf-8"))
    return db


def seed(db):
    for tenant, agent in (("t1", "a1"), ("t2", "a2")):
        db.execute("INSERT INTO tenants(id,slug,display_name,created_at,updated_at) VALUES(?,?,?,?,?)", (tenant, tenant, tenant, 1, 1))
        db.execute("INSERT INTO agents(id,tenant_id,external_id,display_name,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)", (agent, tenant, agent, agent, "active", 1, 1))
        db.execute("INSERT INTO api_keys(id,tenant_id,label,key_prefix,key_hash,status,created_at,expires_at,last_used_at) VALUES(?,?,?,?,?,'active',1,?,?)", ("k"+tenant,tenant,"key","a2a_",tenant*32,150 if tenant=="t1" else None,None))
    db.execute("UPDATE agents SET updated_at=10 WHERE id='a1'")
    db.execute("UPDATE agents SET updated_at=90 WHERE id='a2'")
    db.execute("INSERT INTO messages(id,tenant_id,conversation_id,sender_agent_id,idempotency_key,payload_json,created_at,updated_at) VALUES('m1','t1','c1','a1','i1','{}',1,1)")
    db.execute("INSERT INTO delivery_outbox(id,tenant_id,message_id,payload_json,status,attempts,next_attempt_at,created_at,updated_at) VALUES('d1','t1','m1','{}','dead',4,1,1,1)")
    for task, tenant, agent, attempts in (("task1","t1","a1",2),("task3","t1","a1",8),("task2","t2","a2",2)):
        db.execute("INSERT INTO a2a_tasks(id,tenant_id,context_id,initiator_agent_id,idempotency_key,status,task_json,created_at,updated_at,execution_attempts,execution_lease_until,execution_lease_token) VALUES(?,?,?,?,?,'working','{}',1,1,?,50,?)", (task,tenant,"ctx-"+task,agent,"idem-"+task,attempts,"token-"+task))
        db.execute("INSERT INTO task_outbox(id,tenant_id,task_id,payload_json,status,attempts,next_attempt_at,created_at,updated_at) VALUES(?,?,?,'{}','dispatched',1,1,1,1)", ("o-"+task,tenant,task))
    db.commit()


def test_agent_stale_sweep_preserves_heartbeat_and_foreign_tenant():
    db = database()
    seed(db)
    changed = db.execute("""UPDATE agents SET status='unavailable',updated_at=200
      WHERE tenant_id='t1' AND status='active' AND updated_at<=100
      AND id IN (SELECT id FROM agents WHERE tenant_id='t1' AND status='active' AND updated_at<=100 ORDER BY updated_at,id LIMIT 100)
      RETURNING id""").fetchall()
    assert changed == [("a1",)]
    assert db.execute("SELECT status FROM agents WHERE id='a1'").fetchone()[0] == "unavailable"
    assert db.execute("SELECT status FROM agents WHERE id='a2'").fetchone()[0] == "active"


def test_task_recovery_retry_and_exhaustion_repair_only_exact_task_outbox_ids():
    db = database()
    seed(db)
    rows = db.execute("""UPDATE a2a_tasks SET status=CASE WHEN execution_attempts>=8 THEN 'failed' ELSE 'submitted' END,
      error_json=json_object('code','task_execution_lease_expired'),updated_at=200,
      completed_at=CASE WHEN execution_attempts>=8 THEN 200 ELSE NULL END,
      execution_lease_until=NULL,execution_lease_token=NULL
      WHERE tenant_id='t1' AND id IN (SELECT id FROM a2a_tasks WHERE tenant_id='t1' AND status='working'
      AND execution_lease_until<=200 ORDER BY execution_lease_until,id LIMIT 100)
      RETURNING id,status""").fetchall()
    retry_ids = [row[0] for row in rows if row[1] == "submitted"]
    exhausted_ids = [row[0] for row in rows if row[1] == "failed"]
    assert retry_ids == ["task1"]
    assert exhausted_ids == ["task3"]
    db.execute("UPDATE task_outbox SET status='pending',attempts=0,next_attempt_at=200,lease_until=NULL,lease_token=NULL,last_error_code='task_execution_lease_expired',updated_at=200 WHERE tenant_id='t1' AND task_id IN (?) AND status IN ('dispatched','dead')", retry_ids)
    db.execute("UPDATE task_outbox SET status='dead',lease_until=NULL,lease_token=NULL,last_error_code='task_execution_attempts_exhausted',updated_at=200 WHERE tenant_id='t1' AND task_id IN (?) AND status!='dead'", exhausted_ids)
    assert db.execute("SELECT status FROM task_outbox WHERE id='o-task1'").fetchone()[0] == "pending"
    assert db.execute("SELECT status FROM task_outbox WHERE id='o-task3'").fetchone()[0] == "dead"
    assert db.execute("SELECT status FROM task_outbox WHERE id='o-task2'").fetchone()[0] == "dispatched"
    assert db.execute("SELECT status FROM a2a_tasks WHERE id='task2'").fetchone()[0] == "working"


def test_dead_letter_listing_and_requeue_are_tenant_scoped_and_keep_attempt_history():
    db = database()
    seed(db)
    db.execute("INSERT INTO delivery_attempts(id,tenant_id,message_id,attempt_no,status,created_at) VALUES('da1','t1','m1',1,'permanent_failure',1)")
    listed = db.execute("SELECT id,message_id,attempts,last_error_code,created_at,updated_at FROM delivery_outbox WHERE tenant_id=? AND status='dead' AND id>? ORDER BY id LIMIT ?", ("t1","",2)).fetchall()
    assert listed == [("d1","m1",4,None,1,1)]
    changed = db.execute("UPDATE delivery_outbox SET status='pending',attempts=0,next_attempt_at=?,lease_until=NULL,lease_token=NULL,last_error_code=NULL,updated_at=? WHERE tenant_id=? AND id=? AND status='dead'", (200,200,"t1","d1")).rowcount
    assert changed == 1
    assert db.execute("SELECT status,attempts,lease_until,lease_token,last_error_code FROM delivery_outbox WHERE id='d1'").fetchone() == ("pending",0,None,None,None)
    assert db.execute("SELECT count(*) FROM delivery_attempts WHERE id='da1'").fetchone()[0] == 1


def test_api_key_posture_uses_only_authenticated_tenant_aggregate():
    db = database()
    seed(db)
    row = db.execute("""SELECT COUNT(*),SUM(CASE WHEN status='active' THEN 1 ELSE 0 END),
      SUM(CASE WHEN status='active' AND expires_at IS NOT NULL AND expires_at<=? THEN 1 ELSE 0 END),
      SUM(CASE WHEN status='active' AND last_used_at IS NULL THEN 1 ELSE 0 END)
      FROM api_keys WHERE tenant_id=?""", (200,"t1")).fetchone()
    assert row == (1,1,1,1)
    assert db.execute("SELECT COUNT(*) FROM api_keys WHERE tenant_id='t2'").fetchone()[0] == 1


def test_scheduler_lane_operations_snapshot_uses_actual_five_lane_schema():
    db = database()
    seed(db)
    db.execute("""INSERT INTO automation_tasks(id,task_key,lane,title,status,priority,dependency_keys_json,payload_json,attempt_count,max_attempts,available_at,created_at,updated_at)
      VALUES('at1','A-1','agent_interconnect','Ready','ready',50,'[]','{}',2,3,10,1,1)""")
    db.execute("""INSERT INTO automation_tasks(id,task_key,lane,title,status,priority,dependency_keys_json,payload_json,attempt_count,max_attempts,available_at,lease_owner,lease_token,lease_expires_at,created_at,updated_at)
      VALUES('at2','A-2','security_permissions','Leased','leased',50,'[]','{}',1,3,10,'runner','tok',20,1,1)""")
    rows = db.execute("""SELECT lane,status,COUNT(*) AS task_count,
      MIN(CASE WHEN status='ready' THEN available_at END),
      MIN(CASE WHEN status='leased' THEN lease_expires_at END),
      SUM(CASE WHEN status='leased' AND lease_expires_at<=25 THEN 1 ELSE 0 END),
      MAX(attempt_count) FROM automation_tasks GROUP BY lane,status ORDER BY lane,status""").fetchall()
    assert ("agent_interconnect","ready",1,10,None,0,2) in rows
    assert ("security_permissions","leased",1,None,20,1,1) in rows
