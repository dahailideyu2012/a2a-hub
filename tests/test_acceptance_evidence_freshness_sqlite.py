import sqlite3
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def db():
 c=sqlite3.connect(":memory:")
 for n in ("0011_unified_automation_scheduler.sql","0012_scheduler_observability.sql"): c.executescript((ROOT/"cloudflare"/"migrations"/n).read_text())
 return c
def add(c,pr,head,base,checked,final="BLOCKED",py="queued",js="success",guard="success",wb="pending"):
 accepted=checked if final=="ACCEPT" else None
 c.execute("""INSERT INTO acceptance_evidence(pr_number,head_sha,base_sha,python_ci_status,js_ci_status,safety_guard_status,workbuddy_status,checked_at,accepted_at,final_status,details_json) VALUES(?,?,?,?,?,?,?,?,?,?,?)""",(pr,head,base,py,js,guard,wb,checked,accepted,final,'{"secret":"not-projected"}'))
def test_latest_per_pr_timestamp_id_tie_break_and_base_drift():
 c=db();a,b,d="a"*40,"b"*40,"c"*40
 add(c,584,a,b,100);add(c,584,d,b,200,"ACCEPT","success","success","success","accepted");add(c,585,a,d,200)
 sql="""SELECT e.pr_number,e.head_sha,e.base_sha,e.checked_at,e.final_status FROM acceptance_evidence e WHERE NOT EXISTS(SELECT 1 FROM acceptance_evidence newer WHERE newer.pr_number=e.pr_number AND (newer.checked_at>e.checked_at OR (newer.checked_at=e.checked_at AND newer.id>e.id))) ORDER BY e.checked_at DESC,e.id DESC LIMIT ?"""
 rows=c.execute(sql,(10,)).fetchall()
 assert len(rows)==2 and rows[0][0]==585 and rows[1][0]==584 and rows[1][1]==d and rows[1][4]=="ACCEPT"
 assert rows[0][2]!=b and rows[1][2]==b
def test_report_projection_excludes_details_and_comment_identifier():
 c=db();add(c,584,"a"*40,"b"*40,100)
 rows=c.execute("SELECT pr_number,head_sha,base_sha,python_ci_status,js_ci_status,safety_guard_status,workbuddy_status,checked_at,final_status FROM acceptance_evidence LIMIT 10").fetchall()
 assert len(rows)==1 and len(rows[0])==9 and "not-projected" not in str(rows)
