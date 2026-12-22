import sqlite3
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def database():
    c=sqlite3.connect(":memory:")
    for n in ("0011_unified_automation_scheduler.sql","0012_scheduler_observability.sql"):
        c.executescript((ROOT/"cloudflare"/"migrations"/n).read_text())
    c.execute("DELETE FROM automation_tasks WHERE task_key LIKE 'LANE-%'")
    return c
def add_task(c,task_id,lane):
    c.execute("""INSERT INTO automation_tasks(id,task_key,lane,title,status,priority,dependency_keys_json,payload_json,max_attempts,attempt_count,available_at,created_at,updated_at) VALUES(?,?,?,'probe','completed',50,'[]','{}',3,2,100,100,100)""",(task_id,"KEY-"+task_id,lane))
def test_retry_recovery_latency_joins_next_attempt_in_real_sqlite():
    c=database()
    add_task(c,"t1","agent_interconnect")
    add_task(c,"t2","billing_operations")
    c.executemany("""INSERT INTO automation_task_attempts(task_id,task_key,lane,attempt_no,outcome,started_at,finished_at,retry_at) VALUES(?,?,?,?,?,?,?,?)""",[
        ("t1","KEY-t1","agent_interconnect",1,"retry_scheduled",100,120,150),
        ("t1","KEY-t1","agent_interconnect",2,"completed",162,180,None),
        ("t2","KEY-t2","billing_operations",1,"retry_scheduled",110,130,170),
    ])
    rows=c.execute("""SELECT a.lane,COUNT(*),SUM(CASE WHEN n.id IS NOT NULL THEN 1 ELSE 0 END),SUM(CASE WHEN n.id IS NULL THEN 1 ELSE 0 END),AVG(MAX(0,a.retry_at-a.finished_at)),MAX(MAX(0,a.retry_at-a.finished_at)),AVG(CASE WHEN n.started_at>=a.retry_at THEN n.started_at-a.retry_at WHEN n.id IS NOT NULL THEN 0 ELSE NULL END),MAX(CASE WHEN n.started_at>=a.retry_at THEN n.started_at-a.retry_at WHEN n.id IS NOT NULL THEN 0 ELSE NULL END) FROM automation_task_attempts a LEFT JOIN automation_task_attempts n ON n.task_id=a.task_id AND n.attempt_no=a.attempt_no+1 WHERE a.outcome='retry_scheduled' AND a.retry_at IS NOT NULL AND a.finished_at>=? AND a.finished_at<? GROUP BY a.lane ORDER BY a.lane""",(90,200)).fetchall()
    assert rows==[("agent_interconnect",1,1,0,30.0,30,12.0,12),("billing_operations",1,0,1,40.0,40,None,None)]
