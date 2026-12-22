import sqlite3
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def test_acceptance_lead_time_uses_append_only_exact_head_evidence():
    c=sqlite3.connect(":memory:")
    for n in ("0011_unified_automation_scheduler.sql","0012_scheduler_observability.sql"):c.executescript((ROOT/"cloudflare"/"migrations"/n).read_text())
    head="a"*40;base="b"*40
    c.execute("""INSERT INTO acceptance_evidence(pr_number,head_sha,base_sha,python_ci_status,js_ci_status,safety_guard_status,workbuddy_status,checked_at,accepted_at,final_status,details_json) VALUES(587,?,?,'success','success','success','pending',100,NULL,'BLOCKED','{}')""",(head,base))
    c.execute("""INSERT INTO acceptance_evidence(pr_number,head_sha,base_sha,python_ci_status,js_ci_status,safety_guard_status,workbuddy_status,checked_at,accepted_at,final_status,details_json) VALUES(587,?,?,'success','success','success','accepted',300,300,'ACCEPT','{}')""",(head,base))
    c.execute("""INSERT INTO acceptance_evidence(pr_number,head_sha,base_sha,python_ci_status,js_ci_status,safety_guard_status,workbuddy_status,checked_at,accepted_at,final_status,details_json) VALUES(588,?,?,'success','success','success','blocked',200,NULL,'BLOCKED','{}')""",("c"*40,base))
    rows=c.execute("""SELECT pr_number,head_sha,base_sha,MIN(checked_at),MAX(checked_at),MIN(CASE WHEN final_status='ACCEPT' THEN accepted_at END),MAX(CASE WHEN final_status='REJECTED' THEN 1 ELSE 0 END),COUNT(*) FROM acceptance_evidence WHERE checked_at>=? AND checked_at<? GROUP BY pr_number,head_sha,base_sha ORDER BY MIN(checked_at),pr_number,head_sha LIMIT ?""",(0,1000,200)).fetchall()
    assert rows==[(587,head,base,100,300,300,0,2),(588,"c"*40,base,200,200,None,0,1)]
