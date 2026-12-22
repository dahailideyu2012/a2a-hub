import sqlite3
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def database():
    c=sqlite3.connect(":memory:")
    for n in ("0011_unified_automation_scheduler.sql","0012_scheduler_observability.sql"):c.executescript((ROOT/"cloudflare"/"migrations"/n).read_text())
    return c
def test_alert_resolution_latency_pairs_each_open_with_next_resolution():
    c=database()
    rows=[("a","agent_interconnect","backlog_high","opened",1000),("a","agent_interconnect","backlog_high","updated",1100),("a","agent_interconnect","backlog_high","resolved",1120),("b","billing_operations","retry_spike","opened",1200)]
    for key,lane,kind,event,at in rows:c.execute("INSERT INTO scheduler_alert_events(alert_key,lane,alert_type,event_type,current_value,threshold_value,occurred_at) VALUES(?,?,?, ?,1,1,?)",(key,lane,kind,event,at))
    result=c.execute("""WITH opened AS (SELECT e.lane,e.alert_type,e.occurred_at AS opened_at,(SELECT MIN(x.id) FROM scheduler_alert_events x WHERE x.alert_key=e.alert_key AND x.event_type='resolved' AND x.id>e.id) AS resolved_id FROM scheduler_alert_events e WHERE e.event_type='opened' AND e.occurred_at>=? AND e.occurred_at<?),paired AS (SELECT o.lane,o.alert_type,o.opened_at,x.occurred_at AS resolved_at FROM opened o LEFT JOIN scheduler_alert_events x ON x.id=o.resolved_id) SELECT lane,alert_type,CASE WHEN resolved_at IS NULL THEN 'unresolved' WHEN resolved_at-opened_at<300 THEN 'under_5m' WHEN resolved_at-opened_at<3600 THEN '5m_to_1h' WHEN resolved_at-opened_at<86400 THEN '1h_to_24h' ELSE 'over_24h' END AS resolution_band,COUNT(*),AVG(CASE WHEN resolved_at>=opened_at THEN resolved_at-opened_at ELSE 0 END),MAX(CASE WHEN resolved_at>=opened_at THEN resolved_at-opened_at ELSE 0 END) FROM paired GROUP BY lane,alert_type,resolution_band ORDER BY lane,alert_type,resolution_band""",(900,2000)).fetchall()
    assert result==[("agent_interconnect","backlog_high","under_5m",1,120.0,120),("billing_operations","retry_spike","unresolved",1,None,None)]
