import sqlite3
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def database():
    c=sqlite3.connect(":memory:")
    for name in ("0011_unified_automation_scheduler.sql","0012_scheduler_observability.sql"):
        c.executescript((ROOT/"cloudflare"/"migrations"/name).read_text())
    c.execute("DELETE FROM automation_tasks WHERE task_key LIKE 'LANE-%'")
    return c
def add_task(c,task_id,lane):
    c.execute("""INSERT INTO automation_tasks(id,task_key,lane,title,status,priority,dependency_keys_json,payload_json,attempt_count,max_attempts,available_at,created_at,updated_at) VALUES(?,?,?,'probe','ready',50,'[]','{}',0,3,0,0,0)""",(task_id,"KEY-"+task_id,lane))
def test_throughput_aggregates_real_attempt_rows_by_lane_outcome_and_hour():
    c=database()
    for i,lane,outcome,started,finished in (("a","agent_interconnect","completed",3601,3611),("b","agent_interconnect","completed",3620,3640),("c","security_permissions","retry_scheduled",7200,7215)):
        add_task(c,i,lane)
        c.execute("INSERT INTO automation_task_attempts(task_id,task_key,lane,attempt_no,outcome,error_code,started_at,finished_at,retry_at) VALUES(?,?,?,?,?,?,?,?,?)",(i,"KEY-"+i,lane,1,outcome,"private_error",started,finished,None))
    rows=c.execute("""SELECT lane,outcome,CAST(finished_at / ? AS INTEGER) * ? AS bucket_start,COUNT(*),SUM(CASE WHEN finished_at>=started_at THEN finished_at-started_at ELSE 0 END) FROM automation_task_attempts WHERE finished_at>=? AND finished_at<? GROUP BY lane,outcome,CAST(finished_at / ? AS INTEGER) ORDER BY bucket_start,lane,outcome LIMIT ?""",(3600,3600,3600,86400,3600,3500)).fetchall()
    assert rows==[("agent_interconnect","completed",3600,2,30),("security_permissions","retry_scheduled",7200,1,15)]
    assert "private_error" not in str(rows)
