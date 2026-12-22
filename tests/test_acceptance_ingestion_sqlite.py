"""SQLite schema probes for signed acceptance-ingestion receipts."""
from pathlib import Path
import sqlite3
ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "cloudflare" / "migrations"
def database():
    db=sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    for name in ("0001_commercial_core.sql","0002_delivery_outbox.sql","0003_a2a_tasks.sql",
      "0004_task_outbox.sql","0005_api_rate_limits.sql","0006_outbox_lease_fencing.sql",
      "0007_task_execution_leases.sql","0008_audit_events.sql","0009_subscription_billing.sql",
      "0010_subscription_events.sql","0011_unified_automation_scheduler.sql","0013_acceptance_ingest_receipts.sql"):
        db.executescript((MIGRATIONS/name).read_text(encoding="utf-8"))
    return db
def insert(db,source="github_actions",event_id="evt-1"):
    if source=="github_actions":
        db.execute("""INSERT INTO acceptance_ingest_receipts(source,event_id,pr_number,head_sha,base_sha,
          evidence_type,workflow_name,run_id,run_attempt,ci_status,issued_at,received_at,payload_digest)
          VALUES(?,?,?,?,?,'ci','CI',123,1,'success',100,101,?)""",
          (source,event_id,574,"a"*40,"b"*40,"c"*64))
    else:
        db.execute("""INSERT INTO acceptance_ingest_receipts(source,event_id,pr_number,head_sha,base_sha,
          evidence_type,workbuddy_verdict,workbuddy_comment_id,issued_at,received_at,payload_digest)
          VALUES(?,?,?,?,?,'workbuddy','accepted','7933000000',100,101,?)""",
          (source,event_id,574,"a"*40,"b"*40,"d"*64))
def test_ci_and_workbuddy_receipts_are_source_separated_and_immutable():
    db=database();insert(db);insert(db,"workbuddy_relay","evt-wb")
    assert db.execute("SELECT source,evidence_type,ci_status,workbuddy_verdict FROM acceptance_ingest_receipts ORDER BY source").fetchall()==[
      ("github_actions","ci","success",None),("workbuddy_relay","workbuddy",None,"accepted")]
    for sql in ("UPDATE acceptance_ingest_receipts SET ci_status='failure' WHERE event_id='evt-1'",
      "DELETE FROM acceptance_ingest_receipts WHERE event_id='evt-1'"):
        try: db.execute(sql)
        except sqlite3.IntegrityError: pass
        else: raise AssertionError("ingest receipts must be append-only")
def test_event_id_deduplication_and_payload_constraints_are_database_enforced():
    db=database();insert(db)
    try: insert(db)
    except sqlite3.IntegrityError: pass
    else: raise AssertionError("source/event ID must be unique")
    try:
        db.execute("""INSERT INTO acceptance_ingest_receipts(source,event_id,pr_number,head_sha,base_sha,
          evidence_type,workflow_name,run_id,run_attempt,ci_status,issued_at,received_at,payload_digest)
          VALUES('github_actions','bad',574,? ,?,'ci','CI',123,1,'success',100,101,?)""",
          ("g"*40,"b"*40,"z"*64))
    except sqlite3.IntegrityError: pass
    else: raise AssertionError("non-hex payload digest must be rejected")
