import sqlite3
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def database():
    c=sqlite3.connect(":memory:")
    for name in ("0011_unified_automation_scheduler.sql","0012_scheduler_observability.sql"):
        c.executescript((ROOT/"cloudflare"/"migrations"/name).read_text())
    c.execute("DELETE FROM automation_tasks WHERE task_key LIKE 'LANE-%'")
    return c
def add_task(c,task_id,lane,status,now,expiry=None):
    c.execute("""INSERT INTO automation_tasks(id,task_key,lane,title,status,priority,dependency_keys_json,payload_json,attempt_count,max_attempts,available_at,lease_owner,lease_token,lease_expires_at,created_at,updated_at) VALUES(?,?,?,'health probe',?,50,'[]','{}',0,3,?,?,?,?,?,?)""",(task_id,"KEY-"+task_id,lane,status,now,"runner" if status=="leased" else None,"token" if status=="leased" else None,expiry,now,now))
def test_runtime_health_aggregates_tasks_alerts_and_attempts_without_sensitive_projection():
    c=database();add_task(c,"ready","agent_interconnect","ready",900);add_task(c,"lease","agent_interconnect","leased",900,950)
    c.execute("INSERT INTO scheduler_alerts(alert_key,lane,alert_type,severity,state,current_value,threshold_value,first_seen_at,last_seen_at) VALUES('x','agent_interconnect','backlog_high','critical','open',10,5,900,900)")
    c.execute("INSERT INTO automation_task_attempts(task_id,task_key,lane,attempt_no,outcome,error_code,started_at,finished_at) VALUES('ready','KEY-ready','agent_interconnect',1,'completed','private_error',900,950)")
    tasks=c.execute("""SELECT lane,COUNT(*),SUM(CASE WHEN status='ready' THEN 1 ELSE 0 END),SUM(CASE WHEN status='leased' AND lease_expires_at<=? THEN 1 ELSE 0 END) FROM automation_tasks GROUP BY lane""",(1000,)).fetchall()
    alerts=c.execute("SELECT lane,severity,COUNT(*) FROM scheduler_alerts WHERE state='open' GROUP BY lane,severity").fetchall()
    attempts=c.execute("SELECT lane,outcome,COUNT(*) FROM automation_task_attempts WHERE finished_at>=? GROUP BY lane,outcome",(1000-86400,)).fetchall()
    assert tasks==[("agent_interconnect",2,1,1)]
    assert alerts==[("agent_interconnect","critical",1)]
    assert attempts==[("agent_interconnect","completed",1)]
    assert "private_error" not in str((tasks,alerts,attempts))
