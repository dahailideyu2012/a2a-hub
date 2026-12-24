"""SQLite integration checks for scheduler lease generation fencing."""
import sqlite3
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]


def database():
    db=sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    for migration in sorted((ROOT/"cloudflare"/"migrations").glob("*.sql")):
        db.executescript(migration.read_text(encoding="utf-8"))
    return db


def test_claim_and_renewal_advance_generation_and_reject_stale_owners():
    db=database()
    try:
        cols={row[1] for row in db.execute("PRAGMA table_info(automation_tasks)")}
        assert "lease_generation" in cols
        db.execute("INSERT INTO automation_tasks(id,task_key,lane,title,status,available_at,lease_owner,lease_token,lease_expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                   ("task-1","task-1","platform_operations","Task","leased",1,"worker","a"*32,200,1,1))
        claim="UPDATE automation_tasks SET lease_generation=lease_generation+1 WHERE task_key=? AND status='leased' RETURNING lease_generation"
        assert db.execute(claim,("task-1",)).fetchone()[0]==1
        renew=("UPDATE automation_tasks SET lease_generation=lease_generation+1,lease_expires_at=MAX(?,lease_expires_at) "
               "WHERE task_key=? AND status='leased' AND lease_token=? AND lease_generation=? AND lease_expires_at>? RETURNING lease_generation")
        assert db.execute(renew,(220,"task-1","a"*32,1,100)).fetchone()[0]==2
        assert db.execute(renew,(240,"task-1","a"*32,1,100)).fetchone() is None
        finish=("UPDATE automation_tasks SET status='completed',lease_owner=NULL,lease_token=NULL,lease_expires_at=NULL "
                "WHERE task_key=? AND status='leased' AND lease_token=? AND lease_generation=? AND lease_expires_at>?")
        assert db.execute(finish,("task-1","a"*32,1,100)).rowcount==0
        assert db.execute(finish,("task-1","a"*32,2,100)).rowcount==1
    finally:
        db.close()
