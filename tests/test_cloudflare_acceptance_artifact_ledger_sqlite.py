"""Real SQLite tests for immutable acceptance artifact manifests."""
import sqlite3
from pathlib import Path
import pytest

ROOT=Path(__file__).resolve().parents[1]


def database():
    db=sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    for migration in sorted((ROOT/"cloudflare"/"migrations").glob("*.sql")):
        db.executescript(migration.read_text(encoding="utf-8"))
    cursor=db.execute(
        "INSERT INTO acceptance_evidence(pr_number,head_sha,base_sha,python_ci_status,js_ci_status,safety_guard_status,workbuddy_status,checked_at,final_status,details_json) "
        "VALUES(1,?,?,?,?,?,?,10,'BLOCKED','{}')",
        ("a"*40,"b"*40,"success","success","success","pending"),
    )
    return db,cursor.lastrowid


def test_artifact_ledger_is_append_only_and_idempotent():
    db,evidence_id=database()
    try:
        sql=("INSERT INTO acceptance_artifacts(evidence_id,artifact_key,sha256,size_bytes,media_type,observed_at) "
             "VALUES(?,?,?,?,?,?) ON CONFLICT(evidence_id,artifact_key) DO NOTHING")
        row=(evidence_id,"python-ci","a"*64,42,"application/json",10)
        assert db.execute(sql,row).rowcount==1
        assert db.execute(sql,row).rowcount==0
        assert db.execute("SELECT count(*) FROM acceptance_artifacts WHERE evidence_id=?",(evidence_id,)).fetchone()[0]==1
        with pytest.raises(sqlite3.IntegrityError,match="identity conflict"):
            db.execute(sql,(evidence_id,"python-ci","c"*64,42,"application/json",11))
        with pytest.raises(sqlite3.IntegrityError,match="append-only"):
            db.execute("UPDATE acceptance_artifacts SET size_bytes=99 WHERE evidence_id=?",(evidence_id,))
        with pytest.raises(sqlite3.IntegrityError,match="append-only"):
            db.execute("DELETE FROM acceptance_artifacts WHERE evidence_id=?",(evidence_id,))
        assert db.execute("PRAGMA foreign_key_check").fetchall()==[]
    finally:
        db.close()


def test_artifacts_require_existing_acceptance_evidence():
    db,_=database()
    try:
        with pytest.raises(sqlite3.IntegrityError):
            db.execute("INSERT INTO acceptance_artifacts(evidence_id,artifact_key,sha256,size_bytes,media_type,observed_at) VALUES(999,'x',?,?,?,?)",
                       ("a"*64,1,"application/json",10))
    finally:
        db.close()
