import sqlite3
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def database():
    c=sqlite3.connect(":memory:")
    for name in ("0011_unified_automation_scheduler.sql","0012_scheduler_observability.sql"):
        c.executescript((ROOT/"cloudflare"/"migrations"/name).read_text())
    c.execute("DELETE FROM automation_tasks WHERE task_key LIKE 'LANE-%'")
    return c
def add(c,task_id,lane,created,dependencies):
    c.execute("""INSERT INTO automation_tasks(id,task_key,lane,title,status,priority,dependency_keys_json,payload_json,attempt_count,max_attempts,available_at,created_at,updated_at) VALUES(?,?,?,'blocked probe','blocked',50,?,'{}',0,3,?,?,?)""",(task_id,"KEY-"+task_id,lane,dependencies,created,created,created))
def test_blocked_task_age_bands_and_dependency_edges_use_real_sqlite():
    c=database()
    add(c,"b1","agent_interconnect",90000,'["A","B"]')
    add(c,"b2","agent_interconnect",99000,'["C"]')
    add(c,"b3","security_permissions",99000,'[]')
    rows=c.execute("""SELECT lane,CASE WHEN created_at>=?-3600 THEN 'under_1h' WHEN created_at>=?-86400 THEN '1h_to_24h' WHEN created_at>=?-604800 THEN '1d_to_7d' ELSE 'over_7d' END AS age_band,COUNT(*),MIN(created_at),SUM(json_array_length(dependency_keys_json)) FROM automation_tasks WHERE status='blocked' GROUP BY lane,age_band ORDER BY lane,age_band""",(100000,100000,100000)).fetchall()
    assert rows==[("agent_interconnect","1h_to_24h",1,90000,2),("agent_interconnect","under_1h",1,99000,1),("security_permissions","under_1h",1,99000,0)]
