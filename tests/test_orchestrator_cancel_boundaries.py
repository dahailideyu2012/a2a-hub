from __future__ import annotations

import pytest


@pytest.mark.asyncio
async def test_cancel_unknown_run_is_idempotent_and_does_not_create_state(orchestrator):
    before = orchestrator.list_runs()
    assert await orchestrator.cancel_run("collab-does-not-exist") is False
    assert orchestrator.list_runs() == before
    assert orchestrator.get_run("collab-does-not-exist") is None


@pytest.mark.asyncio
async def test_cancel_completed_run_marks_terminal_and_is_repeatable(orchestrator):
    run = orchestrator.create_run("delegate", "cancel boundary", ["echo-a"])
    await orchestrator.run_sync(run)

    assert run.status == "completed"
    assert await orchestrator.cancel_run(run.id) is True
    assert run.status == "canceled"
    assert await orchestrator.cancel_run(run.id) is True
    assert run.status == "canceled"
