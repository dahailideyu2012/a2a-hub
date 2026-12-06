from __future__ import annotations

import sqlite3

import a2a_hub.github_callback_outbox as outbox_module
from a2a_hub.github_callback_outbox import GithubCallbackOutbox

CALLBACK = {"repository": "owner/repo", "issue_number": 42, "source_comment_id": 9}


def test_lease_expiry_is_inclusive_and_reclaims_with_new_fence(tmp_path, monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(outbox_module.time, "time", lambda: clock[0])
    box = GithubCallbackOutbox(tmp_path / "inclusive-expiry.db", lease_seconds=15)
    assert box.enqueue("inclusive-expiry", CALLBACK, "completed", "done")

    first = box.claim_due()
    assert first is not None and first["attempts"] == 1
    clock[0] += 15

    # The old lease is no longer valid at its exact expiry instant.
    assert box.mark_delivered(first["task_id"], first["lease_token"]) is False
    second = box.claim_due()
    assert second is not None
    assert second["attempts"] == 2
    assert second["lease_token"] != first["lease_token"]


def test_operator_retry_cannot_steal_an_active_processing_lease(tmp_path):
    box = GithubCallbackOutbox(tmp_path / "active-retry.db")
    assert box.enqueue("active-retry", CALLBACK, "completed", "done")
    active = box.claim_due()
    assert active is not None

    assert box.retry(active["task_id"]) is False
    status = box.status(active["task_id"])
    assert status["status"] == "processing"
    assert status["attempts"] == active["attempts"]
    assert box.mark_delivered(active["task_id"], active["lease_token"]) is True


def test_expired_lease_at_attempt_limit_is_dead_not_reclaimed(tmp_path, monkeypatch):
    clock = [2000.0]
    monkeypatch.setattr(outbox_module.time, "time", lambda: clock[0])
    box = GithubCallbackOutbox(
        tmp_path / "exhausted-lease.db", max_attempts=1, lease_seconds=15
    )
    assert box.enqueue("exhausted", CALLBACK, "failed", "output")
    active = box.claim_due()
    assert active is not None and active["attempts"] == 1

    clock[0] += 15
    assert box.claim_due() is None
    status = box.status("exhausted")
    assert status["status"] == "dead"
    with sqlite3.connect(box.path) as conn:
        row = conn.execute(
            "SELECT lease_until, lease_token FROM github_callback_outbox WHERE task_id=?",
            ("exhausted",),
        ).fetchone()
    assert row == (None, None)
