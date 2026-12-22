import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def db():
    c = sqlite3.connect(":memory:")
    for n in ("0011_unified_automation_scheduler.sql", "0012_scheduler_observability.sql"):
        c.executescript((ROOT / "cloudflare" / "migrations" / n).read_text())
    return c


def add(c, i, lane, status, attempts, max_attempts, updated):
    lease = ("probe-runner", "lease-" + i, updated + 300) if status == "leased" else (None, None, None)
    c.execute(
        """INSERT INTO automation_tasks(
            id, task_key, lane, title, status, priority, dependency_keys_json,
            payload_json, max_attempts, attempt_count, available_at, created_at,
            updated_at, lease_owner, lease_token, lease_expires_at
        ) VALUES(?,?,?, 'probe',?,50,'[]','{}',?,?,1,1,?,?,?,?,?)""",
        (i, "K-" + i, lane, status, max_attempts, attempts, updated, *lease),
    )


def test_retry_budget_bands_split_ready_and_leased():
    c = db()
    add(c, "a", "agent_interconnect", "ready", 2, 3, 900)
    add(c, "b", "agent_interconnect", "leased", 1, 3, 950)
    add(c, "c", "agent_interconnect", "ready", 3, 3, 800)
    add(c, "d", "billing_operations", "leased", 0, 3, 990)
    rows = c.execute(
        """SELECT lane,
            CASE WHEN max_attempts-attempt_count<=0 THEN 'none_left'
                 WHEN max_attempts-attempt_count=1 THEN 'one_left'
                 WHEN max_attempts-attempt_count=2 THEN 'two_left'
                 ELSE 'three_or_more_left' END,
            COUNT(*), SUM(CASE WHEN status='ready' THEN 1 ELSE 0 END),
            SUM(CASE WHEN status='leased' THEN 1 ELSE 0 END),
            MAX(MAX(0,?-updated_at))
        FROM automation_tasks
        WHERE status IN ('ready','leased')
        GROUP BY lane,2 ORDER BY lane,2""",
        (1000,),
    ).fetchall()
    assert rows == [
        ("agent_interconnect", "none_left", 1, 1, 0, 200),
        ("agent_interconnect", "one_left", 2, 1, 1, 100),
        ("billing_operations", "three_or_more_left", 1, 0, 1, 10),
    ]
