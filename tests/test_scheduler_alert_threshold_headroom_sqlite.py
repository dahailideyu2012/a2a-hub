import sqlite3
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def db():
 c=sqlite3.connect(":memory:")
 for n in ("0011_unified_automation_scheduler.sql","0012_scheduler_observability.sql"):c.executescript((ROOT/"cloudflare"/"migrations"/n).read_text())
 return c
def test_open_alert_headroom_aggregates_and_excludes_resolved():
 c=db();c.executemany("INSERT INTO scheduler_alerts(alert_key,lane,alert_type,severity,state,current_value,threshold_value,first_seen_at,last_seen_at) VALUES(?,?,?,?,?,?,?,?,?)",[
 ("a","agent_interconnect","backlog_high","critical","open",13,10,1,2),("b","agent_interconnect","backlog_high","critical","open",10,10,1,2),("c","platform_operations","retry_spike","warning","resolved",2,8,1,2)])
 rows=c.execute("SELECT lane,alert_type,severity,COUNT(*),MIN(threshold_value-current_value),SUM(current_value),SUM(threshold_value),MAX(CASE WHEN threshold_value>0 THEN CAST(current_value AS REAL)*100.0/threshold_value END) FROM scheduler_alerts WHERE state='open' GROUP BY lane,alert_type,severity ORDER BY lane,alert_type,severity").fetchall()
 assert rows==[("agent_interconnect","backlog_high","critical",2,-3,23,20,130.0)]
