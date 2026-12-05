from __future__ import annotations

import a2a_hub.github_callback_outbox as outbox_module
from a2a_hub.github_callback_outbox import GithubCallbackOutbox

CALLBACK = {"repository": "owner/repo", "issue_number": 42, "source_comment_id": 9}


def test_t280_stale_worker_cannot_fail_a_reclaimed_lease(tmp_path, monkeypatch):
    clock = [10_000.0]
    monkeypatch.setattr(outbox_module.time, "time", lambda: clock[0])
    path = tmp_path / "stale-failure.db"
    first_worker = GithubCallbackOutbox(path, lease_seconds=15)
    assert first_worker.enqueue("fenced-task", CALLBACK, "completed", "result")

    stale = first_worker.claim_due()
    assert stale is not None
    clock[0] += 16
    current = GithubCallbackOutbox(path, lease_seconds=15).claim_due()
    assert current is not None
    assert current["lease_token"] != stale["lease_token"]

    assert first_worker.mark_failed(
        stale["task_id"], stale["attempts"], stale["lease_token"],
        RuntimeError("late failure from stale worker"),
    ) is False
    assert first_worker.status("fenced-task")["status"] == "processing"
    assert first_worker.mark_delivered(current["task_id"], current["lease_token"])


def test_t281_retry_attempts_stop_at_configured_limit(tmp_path, monkeypatch):
    clock = [20_000.0]
    monkeypatch.setattr(outbox_module.time, "time", lambda: clock[0])
    box = GithubCallbackOutbox(
        tmp_path / "retry-limit.db", max_attempts=2, lease_seconds=15,
        base_backoff=3, max_backoff=10,
    )
    assert box.enqueue("retry-limit", CALLBACK, "failed", "output")

    first = box.claim_due()
    assert first is not None and first["attempts"] == 1
    assert box.mark_failed(
        first["task_id"], first["attempts"], first["lease_token"],
        RuntimeError("first attempt"),
    )
    assert box.status("retry-limit")["status"] == "pending"

    clock[0] += 3
    second = box.claim_due()
    assert second is not None and second["attempts"] == 2
    assert box.mark_failed(
        second["task_id"], second["attempts"], second["lease_token"],
        RuntimeError("final attempt"),
    )
    assert box.status("retry-limit")["status"] == "dead"
    assert box.claim_due() is None


def test_t282_stale_worker_cannot_acknowledge_after_lease_reclaim(tmp_path, monkeypatch):
    clock = [30_000.0]
    monkeypatch.setattr(outbox_module.time, "time", lambda: clock[0])
    box = GithubCallbackOutbox(tmp_path / "stale-ack.db", lease_seconds=15)
    assert box.enqueue("stale-ack", CALLBACK, "completed", "output")

    old = box.claim_due()
    assert old is not None
    clock[0] += 16
    new = box.claim_due()
    assert new is not None
    assert new["lease_token"] != old["lease_token"]
    assert box.mark_delivered(old["task_id"], old["lease_token"]) is False
    assert box.mark_delivered(new["task_id"], new["lease_token"]) is True


def test_t280_stale_worker_token_is_fenced_when_attempt_counter_repeats(tmp_path, monkeypatch):
    """A retry resets attempts, so the lease token must independently fence stale workers."""
    clock = [15_000.0]
    monkeypatch.setattr(outbox_module.time, "time", lambda: clock[0])
    box = GithubCallbackOutbox(tmp_path / "same-attempt-different-token.db", lease_seconds=30)
    assert box.enqueue("same-attempt-task", CALLBACK, "completed", "output")

    stale = box.claim_due()
    assert stale is not None
    assert stale["attempts"] == 1

    # Fail while the lease is still valid, then operator-retry resets attempts.
    assert box.mark_failed(
        stale["task_id"], stale["attempts"], stale["lease_token"],
        RuntimeError("first worker failed"),
    ) is True
    assert box.retry(stale["task_id"]) is True

    fresh = box.claim_due()
    assert fresh is not None
    assert fresh["attempts"] == stale["attempts"] == 1
    assert fresh["lease_token"] != stale["lease_token"]

    assert box.mark_failed(
        stale["task_id"], stale["attempts"], stale["lease_token"],
        RuntimeError("late stale failure"),
    ) is False
    assert box.status("same-attempt-task")["status"] == "processing"
    assert box.mark_delivered(fresh["task_id"], fresh["lease_token"]) is True
