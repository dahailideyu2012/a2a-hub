import sqlite3
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def test_alert_churn_daily_counts_use_real_append_only_event_ledger():
    c=sqlite3.connect(":memory:")
    for n in ("0011_unified_automation_scheduler.sql","0012_scheduler_observability.sql"):c.executescript((ROOT/"cloudflare"/"migrations"/n).read_text())
    rows=[("a","agent_interconnect","backlog_high","opened",86500),("b","agent_interconnect","backlog_high","updated",87000),("c","security_permissions","retry_spike","resolved",90000)]
    for key,lane,kind,event,at in rows:c.execute("INSERT INTO scheduler_alert_events(alert_key,lane,alert_type,event_type,current_value,threshold_value,occurred_at) VALUES(?,?,?,?,1,1,?)",(key,lane,kind,event,at))
    result=c.execute("""SELECT lane,alert_type,event_type,CAST(occurred_at/86400 AS INTEGER)*86400,COUNT(*),MIN(occurred_at),MAX(occurred_at) FROM scheduler_alert_events WHERE occurred_at>=? AND occurred_at<? GROUP BY lane,alert_type,event_type,CAST(occurred_at/86400 AS INTEGER) ORDER BY 4,lane,alert_type,event_type LIMIT ?""",(86400,172800,2400)).fetchall()
    assert result==[("agent_interconnect","backlog_high","opened",86400,1,86500,86500),("agent_interconnect","backlog_high","updated",86400,1,87000,87000),("security_permissions","retry_spike","resolved",86400,1,90000,90000)]
