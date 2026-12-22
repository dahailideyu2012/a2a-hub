import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def database():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    for name in ("0001_commercial_core.sql", "0002_delivery_outbox.sql", "0003_a2a_tasks.sql", "0004_task_outbox.sql", "0005_api_rate_limits.sql", "0006_outbox_lease_fencing.sql", "0007_task_execution_leases.sql", "0008_audit_events.sql", "0009_subscription_billing.sql", "0010_subscription_events.sql", "0011_unified_automation_scheduler.sql", "0012_scheduler_observability.sql"):
        db.executescript((ROOT / "cloudflare" / "migrations" / name).read_text())
    return db


def add_attempt(db, task_id, lane, outcome, started, finished):
    db.execute(
        """INSERT INTO automation_tasks(id,task_key,lane,title,status,priority,dependency_keys_json,payload_json,max_attempts,attempt_count,available_at,created_at,updated_at,completed_at)
        VALUES(?,?,?,'probe','completed',50,'[]','{}',3,1,?,?,?,?)""",
        (task_id, "K-" + task_id, lane, started, started, finished, finished),
    )
    db.execute(
        """INSERT INTO automation_task_attempts(task_id,task_key,lane,attempt_no,outcome,started_at,finished_at)
        VALUES(?,?,?,?,?,?,?)""",
        (task_id, "K-" + task_id, lane, 1, outcome, started, finished),
    )


def test_attempt_duration_bands_and_seven_day_window():
    db = database()
    add_attempt(db, "a", "agent_interconnect", "completed", 1000, 1050)
    add_attempt(db, "b", "agent_interconnect", "completed", 1000, 1200)
    add_attempt(db, "c", "security_permissions", "retry_scheduled", 1000, 2800)
    add_attempt(db, "old", "security_permissions", "completed", 1, 2)
    rows = db.execute(
        """SELECT lane,outcome,CASE WHEN finished_at-started_at<60 THEN 'under_1m'
        WHEN finished_at-started_at<300 THEN '1m_to_5m'
        WHEN finished_at-started_at<1800 THEN '5m_to_30m' ELSE '30m_or_more' END,
        COUNT(*),AVG(finished_at-started_at),MAX(finished_at-started_at)
        FROM automation_task_attempts WHERE finished_at>=? AND finished_at<?
        GROUP BY lane,outcome,3 ORDER BY lane,outcome,CASE 3 WHEN 'under_1m' THEN 1 WHEN '1m_to_5m' THEN 2 WHEN '5m_to_30m' THEN 3 ELSE 4 END""",
        (100, 3000),
    ).fetchall()
    assert rows == [
        ("agent_interconnect", "completed", "1m_to_5m", 1, 200.0, 200),
        ("agent_interconnect", "completed", "under_1m", 1, 50.0, 50),
        ("security_permissions", "retry_scheduled", "5m_to_30m", 1, 1800.0, 1800),
    ]
