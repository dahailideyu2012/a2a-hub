from __future__ import annotations

import asyncio

import pytest

from a2a_hub.adapters import base


class FakeProcess:
    def __init__(self, pid: int, returncode: int | None = None) -> None:
        self.pid = pid
        self.returncode = returncode


def test_register_rejects_a_second_live_process_for_same_task_id():
    registry = base.ProcessRegistry()
    first = FakeProcess(101)
    second = FakeProcess(102)

    registry.register("task-1", first)

    with pytest.raises(RuntimeError, match="already has a running process"):
        registry.register("task-1", second)

    assert registry.is_running("task-1")
    assert registry._procs["task-1"] is first


def test_exited_process_can_be_replaced_and_stale_unregister_is_fenced():
    registry = base.ProcessRegistry()
    first = FakeProcess(101)
    second = FakeProcess(102)

    registry.register("task-1", first)
    first.returncode = 0
    registry.register("task-1", second)

    assert registry.unregister("task-1", first) is False
    assert registry.is_running("task-1")
    assert registry._procs["task-1"] is second


def test_unregister_only_removes_the_matching_process():
    registry = base.ProcessRegistry()
    process = FakeProcess(101)
    registry.register("task-1", process)

    assert registry.unregister("task-1", process) is True
    assert registry.is_running("task-1") is False
    assert "task-1" not in registry._procs


@pytest.mark.asyncio
async def test_kill_all_uses_process_identity_snapshot(monkeypatch):
    registry = base.ProcessRegistry()
    old = FakeProcess(101)
    replacement = FakeProcess(102)
    registry.register("task-1", old)
    terminated: list[int] = []

    async def terminate(proc):
        terminated.append(proc.pid)
        proc.returncode = 0
        # Simulate a new execution reusing the task id while cleanup awaits.
        registry.register("task-1", replacement)

    monkeypatch.setattr(base, "_terminate", terminate)

    await registry.kill_all()

    assert terminated == [101]
    assert registry._procs["task-1"] is replacement
    assert registry.is_running("task-1")


@pytest.mark.asyncio
async def test_kill_returns_false_for_missing_or_exited_process(monkeypatch):
    registry = base.ProcessRegistry()
    exited = FakeProcess(101, returncode=0)
    registry.register("task-exited", exited)
    called: list[int] = []

    async def terminate(proc):
        called.append(proc.pid)

    monkeypatch.setattr(base, "_terminate", terminate)

    assert await registry.kill("missing") is False
    assert await registry.kill("task-exited") is False
    assert called == []


@pytest.mark.asyncio
async def test_kill_all_rechecks_each_process_identity_after_prior_await(monkeypatch):
    registry = base.ProcessRegistry()
    first = FakeProcess(201)
    stale_second = FakeProcess(202)
    replacement_second = FakeProcess(203)
    registry.register("task-1", first)
    registry.register("task-2", stale_second)
    terminated: list[int] = []

    async def terminate(proc):
        terminated.append(proc.pid)
        proc.returncode = 0
        if proc is first:
            # Replace a later snapshot entry while kill_all is suspended.
            stale_second.returncode = 0
            registry.register("task-2", replacement_second)

    monkeypatch.setattr(base, "_terminate", terminate)

    await registry.kill_all()

    assert terminated == [201]
    assert registry._procs["task-2"] is replacement_second
    assert registry.is_running("task-2")


@pytest.mark.asyncio
async def test_concurrent_kill_requests_terminate_a_process_once(monkeypatch):
    registry = base.ProcessRegistry()
    process = FakeProcess(301)
    registry.register("task-1", process)
    entered = asyncio.Event()
    release = asyncio.Event()
    calls: list[int] = []

    async def terminate(proc):
        calls.append(proc.pid)
        entered.set()
        await release.wait()
        proc.returncode = 0

    monkeypatch.setattr(base, "_terminate", terminate)
    first = asyncio.create_task(registry.kill("task-1"))
    await entered.wait()
    second = asyncio.create_task(registry.kill("task-1"))
    await asyncio.sleep(0)
    release.set()

    assert await first is True
    assert await second is False
    assert calls == [301]


@pytest.mark.asyncio
async def test_kill_and_kill_all_share_the_same_termination_lock(monkeypatch):
    registry = base.ProcessRegistry()
    process = FakeProcess(302)
    registry.register("task-1", process)
    entered = asyncio.Event()
    release = asyncio.Event()
    calls: list[int] = []

    async def terminate(proc):
        calls.append(proc.pid)
        entered.set()
        await release.wait()
        proc.returncode = 0

    monkeypatch.setattr(base, "_terminate", terminate)
    single = asyncio.create_task(registry.kill("task-1"))
    await entered.wait()
    all_tasks = asyncio.create_task(registry.kill_all())
    await asyncio.sleep(0)
    release.set()

    assert await single is True
    await all_tasks
    assert calls == [302]


@pytest.mark.asyncio
async def test_repeated_kill_after_process_exit_is_a_noop(monkeypatch):
    registry = base.ProcessRegistry()
    process = FakeProcess(303)
    registry.register("task-1", process)
    calls: list[int] = []

    async def terminate(proc):
        calls.append(proc.pid)
        proc.returncode = 0

    monkeypatch.setattr(base, "_terminate", terminate)

    assert await registry.kill("task-1") is True
    assert await registry.kill("task-1") is False
    assert await registry.kill_all() is None
    assert calls == [303]



@pytest.mark.asyncio
async def test_kill_all_attempts_remaining_processes_after_one_failure(monkeypatch):
    registry = base.ProcessRegistry()
    first = FakeProcess(401)
    second = FakeProcess(402)
    registry.register("task-1", first)
    registry.register("task-2", second)
    attempted: list[int] = []

    async def terminate(proc):
        attempted.append(proc.pid)
        if proc is first:
            raise RuntimeError("synthetic termination failure")
        proc.returncode = 0

    monkeypatch.setattr(base, "_terminate", terminate)

    with pytest.raises(RuntimeError, match="synthetic termination failure"):
        await registry.kill_all()

    assert attempted == [401, 402]
    assert first.returncode is None
    assert second.returncode == 0


@pytest.mark.asyncio
async def test_kill_all_propagates_cancelled_error_and_does_not_continue(monkeypatch):
    registry = base.ProcessRegistry()
    first, second = FakeProcess(501), FakeProcess(502)
    registry.register("task-1", first)
    registry.register("task-2", second)
    attempted: list[int] = []

    async def terminate(proc):
        attempted.append(proc.pid)
        if proc is first:
            raise asyncio.CancelledError()
        proc.returncode = 0

    monkeypatch.setattr(base, "_terminate", terminate)
    with pytest.raises(asyncio.CancelledError):
        await registry.kill_all()

    assert attempted == [501]
    assert registry._procs["task-2"] is second
    assert second.returncode is None


@pytest.mark.asyncio
async def test_external_cancellation_during_kill_all_propagates_and_unlocks(monkeypatch):
    registry = base.ProcessRegistry()
    process = FakeProcess(503)
    registry.register("task-1", process)
    entered, never_release = asyncio.Event(), asyncio.Event()
    calls: list[int] = []

    async def blocked_terminate(proc):
        calls.append(proc.pid)
        entered.set()
        await never_release.wait()

    monkeypatch.setattr(base, "_terminate", blocked_terminate)
    worker = asyncio.create_task(registry.kill_all())
    await entered.wait()
    worker.cancel()
    with pytest.raises(asyncio.CancelledError):
        await worker

    async def successful_terminate(proc):
        calls.append(proc.pid)
        proc.returncode = 0

    monkeypatch.setattr(base, "_terminate", successful_terminate)
    await asyncio.wait_for(registry.kill_all(), timeout=1)
    assert calls == [503, 503]
    assert process.returncode == 0


@pytest.mark.asyncio
async def test_cancellation_after_first_cleanup_preserves_remaining_snapshot(monkeypatch):
    registry = base.ProcessRegistry()
    first, second = FakeProcess(504), FakeProcess(505)
    registry.register("task-1", first)
    registry.register("task-2", second)
    second_entered = asyncio.Event()
    never_release = asyncio.Event()
    attempted: list[int] = []

    async def terminate(proc):
        attempted.append(proc.pid)
        if proc is second:
            second_entered.set()
            await never_release.wait()
        proc.returncode = 0

    monkeypatch.setattr(base, "_terminate", terminate)
    worker = asyncio.create_task(registry.kill_all())
    await second_entered.wait()
    worker.cancel()
    with pytest.raises(asyncio.CancelledError):
        await worker

    assert attempted == [504, 505]
    assert first.returncode == 0
    assert second.returncode is None
    assert registry._procs["task-2"] is second

@pytest.mark.asyncio
async def test_kill_all_does_not_sweep_process_registered_after_snapshot(monkeypatch):
    registry = base.ProcessRegistry()
    first, late = FakeProcess(601), FakeProcess(602)
    registry.register("task-first", first)
    entered, release = asyncio.Event(), asyncio.Event()
    attempted: list[int] = []

    async def terminate(proc):
        attempted.append(proc.pid)
        if proc is first:
            entered.set()
            await release.wait()
        proc.returncode = 0

    monkeypatch.setattr(base, "_terminate", terminate)
    worker = asyncio.create_task(registry.kill_all())
    await entered.wait()
    registry.register("task-late", late)
    release.set()
    await worker

    assert attempted == [601]
    assert late.returncode is None
    assert registry._procs["task-late"] is late
    assert registry.is_running("task-late")


@pytest.mark.asyncio
async def test_cancelled_single_kill_releases_process_lock_for_retry(monkeypatch):
    registry = base.ProcessRegistry()
    process = FakeProcess(603)
    registry.register("task-1", process)
    entered, never_release = asyncio.Event(), asyncio.Event()
    calls: list[int] = []

    async def blocked_terminate(proc):
        calls.append(proc.pid)
        entered.set()
        await never_release.wait()

    monkeypatch.setattr(base, "_terminate", blocked_terminate)
    worker = asyncio.create_task(registry.kill("task-1"))
    await entered.wait()
    worker.cancel()
    with pytest.raises(asyncio.CancelledError):
        await worker

    assert registry._procs["task-1"] is process
    assert process.returncode is None

    async def successful_terminate(proc):
        calls.append(proc.pid)
        proc.returncode = 0

    monkeypatch.setattr(base, "_terminate", successful_terminate)
    assert await asyncio.wait_for(registry.kill("task-1"), timeout=1) is True
    assert calls == [603, 603]
    assert process.returncode == 0
\n