from pathlib import Path
import sqlite3
import pytest
ROOT=Path(__file__).resolve().parents[1]
def test_scheduler_run_history_is_fenced_and_finalized_once():
 db=sqlite3.connect(":memory:");db.row_factory=sqlite3.Row;db.execute("PRAGMA foreign_keys=ON")
 try:
  db.executescript((ROOT/"cloudflare"/"migrations"/"0022_platform_scheduler_run_history.sql").read_text())
  db.execute("INSERT INTO platform_scheduler_runs(run_id,coordinator_key,coordinator_generation,lane,status,started_at) VALUES('r1','global',2,'agent_interconnect','running',10)")
  assert db.execute("UPDATE platform_scheduler_runs SET status='completed',completed_at=20,claimed_count=4,completed_count=3,retried_count=1 WHERE run_id='r1' AND coordinator_key='global' AND coordinator_generation=2 AND status='running' AND started_at<=20").rowcount==1
  assert db.execute("UPDATE platform_scheduler_runs SET status='failed',completed_at=21 WHERE run_id='r1' AND status='running'").rowcount==0
  with pytest.raises(sqlite3.IntegrityError):db.execute("UPDATE platform_scheduler_runs SET completed_count=99 WHERE run_id='r1'")
  with pytest.raises(sqlite3.IntegrityError):db.execute("DELETE FROM platform_scheduler_runs WHERE run_id='r1'")
  row=db.execute("SELECT status,claimed_count,completed_count,retried_count FROM platform_scheduler_runs WHERE run_id='r1'").fetchone()
  assert tuple(row)==("completed",4,3,1)
  assert db.execute("PRAGMA foreign_key_check").fetchall()==[]
 finally:db.close()
