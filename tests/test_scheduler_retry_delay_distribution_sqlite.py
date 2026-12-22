import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def database():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    for name in ("0001_commercial_core.sql", "0002_delivery_outbox.sql", "0003_a2a_tasks.sql", "0004_task_outbox.sql", "0005_api_rate_limits.sql", "0006_outbox_lease_fencing.sql", "0007_task_execution_leases.sql", "0008_audit_events.sql", "0009_subscription_billing.sql", "0010_subscription_events.sql", "0011_unified_automation_scheduler.sql", "0012_scheduler_observability.sql"):
        db.executescript((ROOT / "cloudflare" / "migrations" / name).read_text())
    return db


def add_attempt(db, task_id, lane, finished, retry_at, outcome="retry_scheduled"):
    db.execute(
        """INSERT INTO automation_tasks(id,task_key,lane,title,status,priority,dependency_keys_json,payload_json,max_attempts,attempt_count,available_at,created_at,updated_at)
        VALUES(?,?,?,'probe','ready',50,'[]','{}',3,1,?,?,?)""",
        (task_id, "K-" + task_id, lane, finished, finished, finished),
    )
    db.execute(
        """INSERT INTO automation_task_attempts(task_id,task_key,lane,attempt_no,outcome,started_at,finished_at,retry_at)
        VALUES(?,?,?,?,?,?,?,?)""",
        (task_id, "K-" + task_id, lane, 1, outcome, finished - 10, finished, retry_at),
    )


def test_retry_delay_bands_exclude_invalid_and_out_of_window_rows():
    db = database()
    add_attempt(db, "a", "agent_interconnect", 1000, 1050)
    add_attempt(db, "b", "agent_interconnect", 1000, 1120)
    add_attempt(db, "c", "security_permissions", 1000, 2800)
    add_attempt(db, "bad", "security_permissions", 1000, 900)
    add_attempt(db, "old", "billing_operations", 1, 61)
    add_attempt(db, "done", "billing_operations", 1000, 1100, "completed")
    rows = db.execute(
        """SELECT lane,CASE WHEN retry_at-finished_at<60 THEN 'under_1m'
        WHEN retry_at-finished_at<300 THEN '1m_to_5m'
        WHEN retry_at-finished_at<1800 THEN '5m_to_30m' ELSE '30m_or_more' END,
        COUNT(*),AVG(retry_at-finished_at),MAX(retry_at-finished_at)
        FROM automation_task_attempts
        WHERE outcome='retry_scheduled' AND retry_at IS NOT NULL AND retry_at>=finished_at
        AND finished_at>=? AND finished_at<? GROUP BY lane,2 ORDER BY lane,CASE delay_band WHEN 'under_1m' THEN 1 WHEN '1m_to_5m' THEN 2 WHEN '5m_to_30m' THEN 3 ELSE 4 END""",
        (100, 3000),
    ).fetchall()
    assert rows == [
        ("agent_interconnect", "under_1m", 1, 50.0, 50),
        ("agent_interconnect", "1m_to_5m", 1, 120.0, 120),
        ("security_permissions", "30m_or_more", 1, 1800.0, 1800),
    ]
