import sqlite3
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def db():
 c=sqlite3.connect(":memory:")
 for n in ("0011_unified_automation_scheduler.sql","0012_scheduler_observability.sql"):c.executescript((ROOT/"cloudflare"/"migrations"/n).read_text())
 return c
def add(c,pr,sha,checked,status="BLOCKED",wb="pending"):
 c.execute("""INSERT INTO acceptance_evidence(pr_number,head_sha,base_sha,python_ci_status,js_ci_status,safety_guard_status,workbuddy_status,checked_at,accepted_at,final_status,details_json) VALUES(?,?,?,'queued','success','success',?,?,NULL,?,'{}')""",(pr,sha,"b"*40,wb,checked,status))
def test_acceptance_freshness_uses_latest_per_pr_and_id_tiebreak():
 c=db();add(c,593,"a"*40,800);add(c,593,"c"*40,900);add(c,594,"d"*40,700)
 rows=c.execute("""WITH ranked AS (SELECT pr_number,head_sha,checked_at,ROW_NUMBER() OVER(PARTITION BY pr_number ORDER BY checked_at DESC,id DESC) rn FROM acceptance_evidence) SELECT pr_number,head_sha,checked_at,MAX(0,?-checked_at),CASE WHEN checked_at>=?-? THEN 1 ELSE 0 END FROM ranked WHERE rn=1 ORDER BY checked_at DESC,pr_number DESC""",(1000,1000,200)).fetchall()
 assert rows==[(593,"c"*40,900,100,1),(594,"d"*40,700,300,0)]
