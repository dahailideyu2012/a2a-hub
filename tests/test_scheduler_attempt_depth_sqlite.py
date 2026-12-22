import sqlite3
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def test_attempt_depth_aggregates_migration_backed_attempt_rows():
    c=sqlite3.connect(":memory:")
    for n in ("0011_unified_automation_scheduler.sql","0012_scheduler_observability.sql"):c.executescript((ROOT/"cloudflare"/"migrations"/n).read_text())
    c.execute("DELETE FROM automation_tasks WHERE task_key LIKE 'LANE-%'")
    for i in ("a","b"):c.execute("""INSERT INTO automation_tasks(id,task_key,lane,title,status,priority,dependency_keys_json,payload_json,attempt_count,max_attempts,available_at,created_at,updated_at) VALUES(?,?,?,'probe','ready',50,'[]','{}',0,3,0,0,0)""",(i,"K-"+i,"agent_interconnect"))
    for tid,no,outcome,start,end in (("a",1,"retry_scheduled",100,110),("a",2,"completed",120,140),("b",2,"completed",130,150)):
        c.execute("INSERT INTO automation_task_attempts(task_id,task_key,lane,attempt_no,outcome,started_at,finished_at) VALUES(?,?,?,?,?,?,?)",(tid,"K-"+tid,"agent_interconnect",no,outcome,start,end))
    rows=c.execute("""SELECT lane,outcome,attempt_no,COUNT(*),COUNT(DISTINCT task_id),SUM(finished_at-started_at) FROM automation_task_attempts WHERE finished_at>=? AND finished_at<? GROUP BY lane,outcome,attempt_no ORDER BY attempt_no,lane,outcome LIMIT ?""",(0,1000,240)).fetchall()
    assert rows==[("agent_interconnect","retry_scheduled",1,1,1,10),("agent_interconnect","completed",2,2,2,40)]
