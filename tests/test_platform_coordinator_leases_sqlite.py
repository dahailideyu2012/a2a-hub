from pathlib import Path
import sqlite3
ROOT=Path(__file__).resolve().parents[1]
def test_platform_coordinator_lease_fencing_and_restart_safe_alarms():
 db=sqlite3.connect(":memory:");db.row_factory=sqlite3.Row;db.execute("PRAGMA foreign_keys=ON")
 try:
  db.executescript((ROOT/"cloudflare"/"migrations"/"0017_platform_coordinator_leases.sql").read_text())
  acquire="INSERT INTO platform_coordinator_leases(coordinator_key,owner_id,lease_token,generation,acquired_at,expires_at,max_until,updated_at) VALUES(?,?,?,1,?,?,?,?) ON CONFLICT(coordinator_key) DO UPDATE SET owner_id=excluded.owner_id,lease_token=excluded.lease_token,generation=platform_coordinator_leases.generation+1,acquired_at=excluded.acquired_at,expires_at=excluded.expires_at,max_until=excluded.max_until,updated_at=excluded.updated_at WHERE platform_coordinator_leases.expires_at<=? RETURNING generation,lease_token"
  first=db.execute(acquire,("global","worker-a","a"*32,100,160,500,100,100)).fetchone();assert first["generation"]==1
  assert db.execute(acquire,("global","worker-b","b"*32,101,161,501,101,101)).fetchone() is None
  renew="UPDATE platform_coordinator_leases SET expires_at=MIN(?,max_until),updated_at=? WHERE coordinator_key=? AND owner_id=? AND lease_token=? AND generation=? AND expires_at>? AND max_until>? AND MIN(?,max_until)>expires_at RETURNING expires_at"
  assert db.execute(renew,(180,110,"global","worker-a","a"*32,1,110,110,180)).fetchone()[0]==180
  assert db.execute("UPDATE platform_coordinator_leases SET owner_id=NULL,lease_token=NULL,expires_at=200,max_until=NULL WHERE coordinator_key='global' AND lease_token=? AND generation=?",("b"*32,1)).rowcount==0
  assert db.execute(acquire,("global","worker-b","b"*32,201,261,600,201,200)).fetchone()[0]==2
  db.execute("INSERT INTO platform_scheduler_alarms VALUES('alarm-1',1,250,'scheduled','{}',200,200,NULL)")
  due=db.execute("UPDATE platform_scheduler_alarms SET status='fired',fired_at=260,updated_at=260 WHERE alarm_key IN (SELECT alarm_key FROM platform_scheduler_alarms WHERE status='scheduled' AND scheduled_at<=260 ORDER BY scheduled_at,alarm_key LIMIT 5) AND status='scheduled' RETURNING alarm_key,generation").fetchall()
  assert [tuple(x) for x in due]==[("alarm-1",1)]
  assert db.execute("UPDATE platform_scheduler_alarms SET status='fired' WHERE alarm_key='alarm-1' AND status='scheduled'").rowcount==0
  replay="INSERT INTO platform_scheduler_alarms(alarm_key,generation,scheduled_at,status,payload_json,created_at,updated_at) VALUES('alarm-1',1,250,'scheduled','{}',270,270) ON CONFLICT(alarm_key) DO UPDATE SET generation=excluded.generation,scheduled_at=excluded.scheduled_at,status='scheduled',payload_json=excluded.payload_json,updated_at=excluded.updated_at,fired_at=NULL WHERE excluded.generation>platform_scheduler_alarms.generation OR (excluded.generation=platform_scheduler_alarms.generation AND platform_scheduler_alarms.status='scheduled' AND excluded.scheduled_at=platform_scheduler_alarms.scheduled_at AND platform_scheduler_alarms.payload_json=excluded.payload_json)"
  assert db.execute(replay).rowcount==0
  assert db.execute("SELECT status FROM platform_scheduler_alarms WHERE alarm_key='alarm-1'").fetchone()[0]=="fired"
  assert db.execute("PRAGMA foreign_key_check").fetchall()==[]
 finally:db.close()
