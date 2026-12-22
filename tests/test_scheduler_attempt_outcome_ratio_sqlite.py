import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def database():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys=ON")
    for name in ("0001_commercial_core.sql", "0002_delivery_outbox.sql", "0003_a2a_tasks.sql", "0004_task_outbox.sql", "0005_api_rate_limits.sql", "0006_outbox_lease_fencing.sql", "0007_task_execution_leases.sql", "0008_audit_events.sql", "0009_subscription_billing.sql", "0010_subscription_events.sql", "0011_unified_automation_scheduler.sql", "0012_scheduler_observability.sql"):
        db.executescript((ROOT / "cloudflare" / "migrations" / name).read_text())
    return db


def add_attempt(db, task_id, lane, outcome, finished):
    db.execute(
        """INSERT INTO automation_tasks(id,task_key,lane,title,status,priority,dependency_keys_json,payload_json,max_attempts,attempt_count,available_at,created_at,updated_at,completed_at)
        VALUES(?,?,?,'probe','completed',50,'[]','{}',3,1,?,?,?,?)""",
        (task_id, "K-" + task_id, lane, finished, finished, finished, finished),
    )
    db.execute(
        """INSERT INTO automation_task_attempts(task_id,task_key,lane,attempt_no,outcome,started_at,finished_at)
        VALUES(?,?,?,?,?,?,?)""",
        (task_id, "K-" + task_id, lane, 1, outcome, finished - 10, finished),
    )


def test_attempt_outcome_ratio_counts_terminal_and_retry_outcomes():
    db = database()
    add_attempt(db, "a", "agent_interconnect", "completed", 1000)
    add_attempt(db, "b", "agent_interconnect", "completed", 1100)
    add_attempt(db, "c", "agent_interconnect", "retry_scheduled", 1200)
    add_attempt(db, "d", "agent_interconnect", "terminal_failure", 1300)
    add_attempt(db, "e", "agent_interconnect", "lease_expired", 1400)
    add_attempt(db, "old", "billing_operations", "completed", 1)
    rows = db.execute(
        """SELECT lane,COUNT(*),SUM(CASE WHEN outcome='completed' THEN 1 ELSE 0 END),
        SUM(CASE WHEN outcome='retry_scheduled' THEN 1 ELSE 0 END),
        SUM(CASE WHEN outcome='terminal_failure' THEN 1 ELSE 0 END),
        SUM(CASE WHEN outcome='lease_expired' THEN 1 ELSE 0 END),
        ROUND(100.0*SUM(CASE WHEN outcome='completed' THEN 1 ELSE 0 END)/
        NULLIF(SUM(CASE WHEN outcome IN ('completed','terminal_failure','lease_expired') THEN 1 ELSE 0 END),0),2),
        MAX(finished_at) FROM automation_task_attempts WHERE finished_at>=? AND finished_at<?
        GROUP BY lane ORDER BY lane""",
        (100, 3000),
    ).fetchall()
    assert rows == [("agent_interconnect", 5, 2, 1, 1, 1, 50.0, 1400)]
