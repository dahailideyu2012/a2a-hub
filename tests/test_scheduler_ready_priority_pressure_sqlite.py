import sqlite3
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def database():
    c=sqlite3.connect(":memory:")
    for n in ("0011_unified_automation_scheduler.sql","0012_scheduler_observability.sql"):c.executescript((ROOT/"cloudflare"/"migrations"/n).read_text())
    c.execute("DELETE FROM automation_tasks WHERE task_key LIKE 'LANE-%'")
    return c
def add(c,task_id,lane,priority,available):
    c.execute("""INSERT INTO automation_tasks(id,task_key,lane,title,status,priority,dependency_keys_json,payload_json,max_attempts,attempt_count,available_at,created_at,updated_at) VALUES(?,?,?,'probe','ready',?,'[]','{}',3,0,?,?,?)""",(task_id,"KEY-"+task_id,lane,priority,available,available,available))
def test_ready_priority_pressure_uses_real_sqlite_and_due_only_rows():
    c=database()
    add(c,"r1","agent_interconnect",90,900)
    add(c,"r2","agent_interconnect",85,950)
    add(c,"r3","agent_interconnect",50,800)
    add(c,"r4","billing_operations",20,990)
    add(c,"r5","billing_operations",99,1100)
    rows=c.execute("""SELECT lane,CASE WHEN priority>=80 THEN 'urgent' WHEN priority>=60 THEN 'high' WHEN priority>=30 THEN 'normal' ELSE 'low' END,COUNT(*),MIN(available_at),AVG(?-available_at),MAX(?-available_at) FROM automation_tasks WHERE status='ready' AND available_at<=? GROUP BY lane,2 ORDER BY lane,MIN(priority) DESC""",(1000,1000,1000)).fetchall()
    assert rows==[("agent_interconnect","urgent",2,900,75.0,100),("agent_interconnect","normal",1,800,200.0,200),("billing_operations","low",1,990,10.0,10)]
