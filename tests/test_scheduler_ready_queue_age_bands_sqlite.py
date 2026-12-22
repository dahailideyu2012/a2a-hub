import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def db():
    c = sqlite3.connect(":memory:")
    for n in ("0011_unified_automation_scheduler.sql", "0012_scheduler_observability.sql"):
        c.executescript((ROOT / "cloudflare" / "migrations" / n).read_text())
    return c


def add(c, i, lane, available, status="ready"):
    lease = ("probe-runner", "lease-" + i, available + 300) if status == "leased" else (None, None, None)
    c.execute(
        """INSERT INTO automation_tasks(
            id, task_key, lane, title, status, priority, dependency_keys_json,
            payload_json, max_attempts, attempt_count, available_at, created_at,
            updated_at, lease_owner, lease_token, lease_expires_at
        ) VALUES(?,?,?, 'probe',?,50,'[]','{}',3,0,?,?,?,?,?,?)""",
        (i, "K-" + i, lane, status, available, available, available, *lease),
    )


def test_ready_age_bands_exclude_future_and_non_ready_rows():
    c = db()
    add(c, "a", "agent_interconnect", 970)
    add(c, "b", "agent_interconnect", 700)
    add(c, "c", "agent_interconnect", 100)
    add(c, "future", "agent_interconnect", 1100)
    add(c, "leased", "agent_interconnect", 500, "leased")
    rows = c.execute(
        """SELECT
            CASE WHEN ?-available_at<60 THEN 'under_1m'
                 WHEN ?-available_at<300 THEN '1m_to_5m'
                 WHEN ?-available_at<3600 THEN '5m_to_1h'
                 ELSE 'over_1h' END,
            COUNT(*), AVG(MAX(0,?-available_at)), MAX(MAX(0,?-available_at)),
            MIN(available_at)
        FROM automation_tasks
        WHERE status='ready' AND available_at<=?
        GROUP BY 1 ORDER BY 1""",
        (1000, 1000, 1000, 1000, 1000),
    ).fetchall()
    assert rows == [
        ("1m_to_5m", 1, 300.0, 300, 700),
        ("5m_to_1h", 1, 900.0, 900, 100),
        ("under_1m", 1, 30.0, 30, 970),
    ]
