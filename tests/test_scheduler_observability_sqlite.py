"""Real SQLite probes for operational endpoints and scheduler evidence migration."""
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
        "0011_unified_automation_scheduler.sql", "0012_scheduler_observability.sql",
    ):
        db.executescript((MIGRATIONS / name).read_text(encoding="utf-8"))
    return db


def seed(db):
    db.execute("INSERT INTO tenants(id,slug,display_name,created_at,updated_at) VALUES('t1','one','One',1,1)")
    db.execute("INSERT INTO tenants(id,slug,display_name,created_at,updated_at) VALUES('t2','two','Two',1,1)")
    for tenant, agent in (("t1", "a1"), ("t2", "a2")):
        db.execute("INSERT INTO agents(id,tenant_id,external_id,display_name,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)", (agent, tenant, agent, agent, "active", 1, 1))
        db.execute("INSERT INTO api_keys(id,tenant_id,label,key_prefix,key_hash,created_at,last_used_at) VALUES(?,?,?,?,?,?,?)", ("k"+tenant,tenant,"test","a2a_",tenant*32,1,None))
    db.execute("INSERT INTO messages(id,tenant_id,conversation_id,sender_agent_id,idempotency_key,payload_json,created_at,updated_at) VALUES('m1','t1','c1','a1','i1','{}',1,1)")
    db.execute("INSERT INTO delivery_outbox(id,tenant_id,message_id,payload_json,status,attempts,next_attempt_at,created_at,updated_at) VALUES('d1','t1','m1','{}','dead',4,1,1,1)")
    db.execute("INSERT INTO a2a_tasks(id,tenant_id,context_id,initiator_agent_id,idempotency_key,status,task_json,created_at,updated_at,execution_attempts,execution_lease_until,execution_lease_token) VALUES('task1','t1','c1','a1','i1','working','{}',1,1,2,50,'tok1')")
    db.execute("INSERT INTO task_outbox(id,tenant_id,task_id,payload_json,status,attempts,next_attempt_at,created_at,updated_at) VALUES('o1','t1','task1','{}','dispatched',1,1,1,1)")
    db.execute("INSERT INTO a2a_tasks(id,tenant_id,context_id,initiator_agent_id,idempotency_key,status,task_json,created_at,updated_at,execution_attempts,execution_lease_until,execution_lease_token) VALUES('task3','t1','c3','a1','i3','working','{}',1,1,8,50,'tok3')")
    db.execute("INSERT INTO task_outbox(id,tenant_id,task_id,payload_json,status,attempts,next_attempt_at,created_at,updated_at) VALUES('o3','t1','task3','{}','dispatched',2,1,1,1)")
    db.execute("INSERT INTO a2a_tasks(id,tenant_id,context_id,initiator_agent_id,idempotency_key,status,task_json,created_at,updated_at,execution_attempts,execution_lease_until,execution_lease_token) VALUES('task2','t2','c2','a2','i2','working','{}',1,1,2,50,'tok2')")
    db.execute("INSERT INTO task_outbox(id,tenant_id,task_id,payload_json,status,attempts,next_attempt_at,created_at,updated_at) VALUES('o2','t2','task2','{}','dispatched',1,1,1,1)")
    db.commit()


def test_task_recovery_sqlite_updates_only_selected_tenant_task_and_outbox():
    db = database()
    seed(db)
    recovered = db.execute("""UPDATE a2a_tasks SET status=CASE WHEN execution_attempts>=8 THEN 'failed' ELSE 'submitted' END,error_json=json_object('code','task_execution_lease_expired'),updated_at=100,completed_at=CASE WHEN execution_attempts>=8 THEN 100 ELSE NULL END,execution_lease_until=NULL,execution_lease_token=NULL WHERE tenant_id='t1' AND id IN (SELECT id FROM a2a_tasks WHERE tenant_id='t1' AND status='working' AND execution_lease_until<=100 ORDER BY execution_lease_until,id LIMIT 10) RETURNING id,status""").fetchall()
    retry_ids = [row[0] for row in recovered if row[1] == "submitted"]
    exhausted_ids = [row[0] for row in recovered if row[1] == "failed"]
    assert retry_ids == ["task1"]
    assert exhausted_ids == ["task3"]
    db.execute("UPDATE task_outbox SET status='pending',attempts=0,next_attempt_at=100,lease_until=NULL,lease_token=NULL,last_error_code='task_execution_lease_expired',updated_at=100 WHERE tenant_id='t1' AND task_id IN (?) AND status IN ('dispatched','dead')", retry_ids)
    db.execute("UPDATE task_outbox SET status='dead',lease_until=NULL,lease_token=NULL,last_error_code='task_execution_attempts_exhausted',updated_at=100 WHERE tenant_id='t1' AND task_id IN (?) AND status!='dead'", exhausted_ids)
    assert db.execute("SELECT status FROM task_outbox WHERE id='o1'").fetchone()[0] == "pending"
    assert db.execute("SELECT status FROM task_outbox WHERE id='o3'").fetchone()[0] == "dead"
    assert db.execute("SELECT status FROM task_outbox WHERE id='o2'").fetchone()[0] == "dispatched"
    assert db.execute("SELECT status FROM a2a_tasks WHERE id='task2'").fetchone()[0] == "working"


def test_dead_letter_requeue_is_tenant_scoped_and_preserves_attempt_ledger():
    db = database()
    seed(db)
    db.execute("INSERT INTO delivery_attempts(id,tenant_id,message_id,attempt_no,status,created_at) VALUES('da1','t1','m1',1,'permanent_failure',1)")
    db.execute("UPDATE delivery_outbox SET status='pending',attempts=0,next_attempt_at=100,lease_until=NULL,lease_token=NULL,last_error_code=NULL,updated_at=100 WHERE tenant_id='t1' AND id='d1' AND status='dead'")
    assert db.execute("SELECT status,attempts,lease_until,lease_token,last_error_code FROM delivery_outbox WHERE id='d1'").fetchone() == ("pending",0,None,None,None)
    assert db.execute("SELECT count(*) FROM delivery_attempts WHERE id='da1'").fetchone()[0] == 1
    assert db.execute("SELECT status FROM delivery_outbox WHERE tenant_id='t2' AND id='d1'").fetchone() is None


def test_agent_sweep_heartbeat_race_guard_and_api_key_aggregate_are_tenant_fenced():
    db = database()
    seed(db)
    db.execute("UPDATE agents SET updated_at=60 WHERE id='a1'")
    db.execute("UPDATE agents SET status='unavailable',updated_at=100 WHERE tenant_id='t1' AND status='active' AND updated_at<=50 AND id IN (SELECT id FROM agents WHERE tenant_id='t1' AND status='active' AND updated_at<=50 ORDER BY updated_at,id LIMIT 10)")
    assert db.execute("SELECT status FROM agents WHERE id='a1'").fetchone()[0] == "active"
    stats = db.execute("SELECT COUNT(*),SUM(CASE WHEN status='active' THEN 1 ELSE 0 END) FROM api_keys WHERE tenant_id='t1'").fetchone()
    assert stats == (1,1)
    assert db.execute("SELECT COUNT(*) FROM api_keys WHERE tenant_id='t2'").fetchone()[0] == 1


def test_scheduler_lane_snapshot_query_reports_backlog_age_and_expired_leases():
    db = database()
    seed(db)
    db.execute("""INSERT INTO automation_tasks(id,task_key,lane,title,status,priority,dependency_keys_json,payload_json,attempt_count,max_attempts,available_at,created_at,updated_at)
      VALUES('lane1','L-1','agent_interconnect','Ready','ready',50,'[]','{}',2,3,10,1,1)""")
    db.execute("""INSERT INTO automation_tasks(id,task_key,lane,title,status,priority,dependency_keys_json,payload_json,attempt_count,max_attempts,available_at,lease_owner,lease_token,lease_expires_at,created_at,updated_at)
      VALUES('lane2','L-2','security_permissions','Leased','leased',50,'[]','{}',1,3,10,'runner','tok',20,1,1)""")
    rows = db.execute("""SELECT lane,SUM(CASE WHEN status='ready' THEN 1 ELSE 0 END),MIN(CASE WHEN status='ready' THEN available_at END),SUM(CASE WHEN status='leased' AND lease_expires_at<=25 THEN 1 ELSE 0 END) FROM automation_tasks GROUP BY lane ORDER BY lane""").fetchall()
    metrics = {row[0]: row[1:] for row in rows}
    # Migration 0011 seeds one ready inventory task in every lane.
    assert metrics["agent_interconnect"] == (2,10,0)
    assert metrics["security_permissions"][0] == 1
    assert metrics["security_permissions"][1] is not None
    assert metrics["security_permissions"][2] == 1


def test_scheduler_trigger_records_attempts_and_evidence_gate_fails_closed():
    db = database()
    seed(db)
    db.execute("INSERT INTO automation_tasks(id,task_key,lane,title,status,priority,dependency_keys_json,payload_json,attempt_count,max_attempts,available_at,lease_owner,lease_token,lease_expires_at,created_at,updated_at) VALUES('at1','A-1','agent_interconnect','Test','leased',50,'[]','{}',1,3,1,'runner','token',200,1,10)")
    db.execute("UPDATE automation_tasks SET status='ready',available_at=120,lease_owner=NULL,lease_token=NULL,lease_expires_at=NULL,last_error_code='timeout',updated_at=100 WHERE id='at1'")
    attempt = db.execute("SELECT lane,attempt_no,outcome,error_code,retry_at FROM automation_task_attempts WHERE task_id='at1'").fetchone()
    assert attempt == ("agent_interconnect",1,"retry_scheduled","timeout",120)
    db.execute("""INSERT INTO acceptance_evidence(pr_number,head_sha,base_sha,python_ci_status,js_ci_status,safety_guard_status,workbuddy_status,checked_at,accepted_at,final_status,details_json)
      VALUES(571,? ,?,'success','success','success','pending',100,NULL,'BLOCKED','{}')""",("a"*40,"b"*40))
    assert db.execute("SELECT final_status,accepted_at FROM acceptance_evidence WHERE pr_number=571").fetchone() == ("BLOCKED",None)
    db.execute("""INSERT INTO acceptance_evidence(pr_number,head_sha,base_sha,python_ci_status,js_ci_status,safety_guard_status,workbuddy_status,checked_at,accepted_at,final_status,details_json)
      VALUES(571,? ,?,'success','success','success','pending',101,NULL,'BLOCKED','{}')""",("a"*40,"b"*40))
    try:
        db.execute("UPDATE acceptance_evidence SET final_status='ACCEPT' WHERE pr_number=571")
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("acceptance evidence must be append-only")
    try:
        db.execute("""INSERT INTO acceptance_evidence(pr_number,head_sha,base_sha,python_ci_status,js_ci_status,safety_guard_status,workbuddy_status,checked_at,accepted_at,final_status,details_json)
          VALUES(572,? ,?,'success','success','success','pending',100,100,'ACCEPT','{}')""",("c"*40,"b"*40))
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("database must forbid ACCEPT without WorkBuddy")

def test_scheduler_attempt_trigger_records_completion_retry_lease_expiry_and_terminal_failure():
    db = database()
    seed(db)
    cases = (
        ("done", "completed", None, "completed"),
        ("retry", "ready", "temporary_error", "retry_scheduled"),
        ("lease-expired", "failed", "scheduler_lease_expired", "lease_expired"),
        ("terminal", "failed", "max_attempts_exhausted", "terminal_failure"),
    )
    for task_id, final_status, error_code, _ in cases:
        db.execute(
            """INSERT INTO automation_tasks(
              id,task_key,lane,title,status,priority,dependency_keys_json,payload_json,
              attempt_count,max_attempts,available_at,lease_owner,lease_token,
              lease_expires_at,created_at,updated_at
            ) VALUES(?,?,?,'Trigger probe','leased',50,'[]','{}',2,3,1,'runner','token',200,1,10)""",
            (task_id, "KEY-" + task_id, "quality_infrastructure"),
        )
        db.execute(
            """UPDATE automation_tasks SET status=?,last_error_code=?,available_at=120,
              lease_owner=NULL,lease_token=NULL,lease_expires_at=NULL,updated_at=100,
              completed_at=CASE WHEN ?='completed' THEN 100 ELSE NULL END WHERE id=?""",
            (final_status, error_code, final_status, task_id),
        )
    rows = db.execute(
        """SELECT task_id,outcome,error_code,retry_at FROM automation_task_attempts
           WHERE task_id IN ('done','retry','lease-expired','terminal') ORDER BY task_id"""
    ).fetchall()
    assert rows == [
        ("done", "completed", None, None),
        ("lease-expired", "lease_expired", "scheduler_lease_expired", None),
        ("retry", "retry_scheduled", "temporary_error", 120),
        ("terminal", "terminal_failure", "max_attempts_exhausted", None),
    ]


def test_scheduler_alert_tables_persist_open_update_resolve_history_and_enforce_checks():
    db = database()
    seed(db)
    db.execute(
        """INSERT INTO scheduler_alerts(
          alert_key,lane,alert_type,severity,state,current_value,threshold_value,
          first_seen_at,last_seen_at,occurrences,resolved_at
        ) VALUES('agent_interconnect:backlog_high','agent_interconnect','backlog_high',
          'warning','open',30,25,100,100,1,NULL)"""
    )
    db.execute(
        """INSERT INTO scheduler_alert_events(
          alert_key,lane,alert_type,event_type,current_value,threshold_value,occurred_at
        ) VALUES('agent_interconnect:backlog_high','agent_interconnect','backlog_high','opened',30,25,100)"""
    )
    db.execute(
        """UPDATE scheduler_alerts SET current_value=40,last_seen_at=110,occurrences=occurrences+1
           WHERE alert_key='agent_interconnect:backlog_high' AND state='open'"""
    )
    db.execute(
        """INSERT INTO scheduler_alert_events(
          alert_key,lane,alert_type,event_type,current_value,threshold_value,occurred_at
        ) VALUES('agent_interconnect:backlog_high','agent_interconnect','backlog_high','updated',40,25,110)"""
    )
    db.execute(
        """UPDATE scheduler_alerts SET state='resolved',resolved_at=120,last_seen_at=120
           WHERE alert_key='agent_interconnect:backlog_high' AND state='open'"""
    )
    db.execute(
        """INSERT INTO scheduler_alert_events(
          alert_key,lane,alert_type,event_type,current_value,threshold_value,occurred_at
        ) VALUES('agent_interconnect:backlog_high','agent_interconnect','backlog_high','resolved',40,25,120)"""
    )
    assert db.execute(
        "SELECT state,current_value,occurrences,resolved_at FROM scheduler_alerts WHERE alert_key=?",
        ("agent_interconnect:backlog_high",),
    ).fetchone() == ("resolved", 40, 2, 120)
    assert db.execute(
        "SELECT event_type,current_value,occurred_at FROM scheduler_alert_events ORDER BY id"
    ).fetchall() == [("opened", 30, 100), ("updated", 40, 110), ("resolved", 40, 120)]
    try:
        db.execute(
            """INSERT INTO scheduler_alerts(
              alert_key,lane,alert_type,severity,state,current_value,threshold_value,
              first_seen_at,last_seen_at,occurrences
            ) VALUES('bad','not_a_lane','backlog_high','warning','open',1,1,1,1,1)"""
        )
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("scheduler alert lane CHECK must reject unknown lanes")


def test_acceptance_evidence_allows_only_complete_accept_and_is_append_only():
    db = database()
    seed(db)
    db.execute(
        """INSERT INTO acceptance_evidence(
          pr_number,head_sha,base_sha,python_ci_status,js_ci_status,safety_guard_status,
          workbuddy_status,workbuddy_comment_id,checked_at,accepted_at,final_status,details_json
        ) VALUES(573,?,?,'success','success','success','accepted','7933000000',200,200,'ACCEPT','{}')""",
        ("d" * 40, "e" * 40),
    )
    assert db.execute(
        "SELECT final_status,accepted_at,workbuddy_comment_id FROM acceptance_evidence WHERE pr_number=573"
    ).fetchone() == ("ACCEPT", 200, "7933000000")
    for statement in (
        "UPDATE acceptance_evidence SET final_status='BLOCKED' WHERE pr_number=573",
        "DELETE FROM acceptance_evidence WHERE pr_number=573",
    ):
        try:
            db.execute(statement)
        except sqlite3.IntegrityError:
            pass
        else:
            raise AssertionError("acceptance evidence must reject UPDATE and DELETE")
    try:
        db.execute(
            """INSERT INTO acceptance_evidence(
              pr_number,head_sha,base_sha,python_ci_status,js_ci_status,safety_guard_status,
              workbuddy_status,checked_at,accepted_at,final_status,details_json
            ) VALUES(574,?,?,'success','success','success','pending',201,201,'ACCEPT','{}')""",
            ("f" * 40, "e" * 40),
        )
    except sqlite3.IntegrityError:
        pass
    else:
        raise AssertionError("database CHECK must reject ACCEPT without WorkBuddy")

def test_scheduler_alert_event_reader_uses_safe_filters_and_stable_id_cursor():
    db = database()
    seed(db)
    rows = (
        ("agent_interconnect", "backlog_high", "opened", 30, 25, 100),
        ("agent_interconnect", "backlog_high", "updated", 35, 25, 110),
        ("security_permissions", "retry_spike", "resolved", 0, 5, 120),
    )
    for lane, alert_type, event_type, current, threshold, occurred in rows:
        db.execute(
            """INSERT INTO scheduler_alert_events(
              alert_key,lane,alert_type,event_type,current_value,threshold_value,occurred_at
            ) VALUES(?,?,?,?,?,?,?)""",
            (lane + ":" + alert_type, lane, alert_type, event_type, current, threshold, occurred),
        )
    sql = """SELECT id,lane,alert_type,event_type,current_value,threshold_value,occurred_at
             FROM scheduler_alert_events
             WHERE id>? AND (? IS NULL OR lane=?) AND (? IS NULL OR alert_type=?)
               AND (? IS NULL OR event_type=?)
             ORDER BY id ASC LIMIT ?"""
    first = db.execute(sql, (0, "agent_interconnect", "agent_interconnect", None, None, None, None, 2)).fetchall()
    assert [(r[1], r[2], r[3]) for r in first] == [
        ("agent_interconnect", "backlog_high", "opened"),
        ("agent_interconnect", "backlog_high", "updated"),
    ]
    second = db.execute(sql, (first[-1][0], "agent_interconnect", "agent_interconnect", None, None, None, None, 2)).fetchall()
    assert second == []
    filtered = db.execute(sql, (0, None, None, None, None, "resolved", "resolved", 2)).fetchall()
    assert len(filtered) == 1 and filtered[0][3] == "resolved"
    assert [r[0] for r in db.execute("SELECT id FROM scheduler_alert_events ORDER BY id").fetchall()] == sorted(
        r[0] for r in db.execute("SELECT id FROM scheduler_alert_events ORDER BY id").fetchall()
    )
