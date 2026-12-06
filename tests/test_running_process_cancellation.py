from __future__ import annotations

import asyncio
import os
import sys
from pathlib import Path

import pytest

from a2a_hub.adapters import base


async def _consume(stream, ready: asyncio.Event, lines: list[str]) -> None:
    async for line in stream:
        lines.append(line)
        ready.set()


@pytest.mark.asyncio
async def test_canceling_live_stream_reaps_child_and_stdin_feeder(monkeypatch):
    registry = base.ProcessRegistry()
    spawned_processes = []
    feeder_tasks = []
    original_spawn = asyncio.create_subprocess_exec
    original_create_task = asyncio.create_task

    async def track_spawn(*args, **kwargs):
        proc = await original_spawn(*args, **kwargs)
        spawned_processes.append(proc)
        return proc

    def track_task(coro, *args, **kwargs):
        task = original_create_task(coro, *args, **kwargs)
        feeder_tasks.append(task)
        return task

    monkeypatch.setattr(base.asyncio, "create_subprocess_exec", track_spawn)
    monkeypatch.setattr(base.asyncio, "create_task", track_task)

    ready = asyncio.Event()
    lines: list[str] = []
    stream = base.run_command_stream(
        [sys.executable, "-c", "import time; print('ready', flush=True); time.sleep(60)"],
        timeout=30,
        task_id="cancel-live",
        registry=registry,
        # The child deliberately does not read stdin, leaving the feeder blocked.
        stdin_text="x" * (2 * 1024 * 1024),
    )
    consumer = original_create_task(_consume(stream, ready, lines))
    await asyncio.wait_for(ready.wait(), timeout=5)
    assert lines == ["ready"]
    assert registry.is_running("cancel-live")
    assert len(spawned_processes) == 1

    consumer.cancel()
    with pytest.raises(asyncio.CancelledError):
        await consumer

    proc = spawned_processes[0]
    assert proc.returncode is not None
    assert not registry.is_running("cancel-live")
    assert "cancel-live" not in registry._procs
    assert feeder_tasks and all(task.done() for task in feeder_tasks)


@pytest.mark.asyncio
@pytest.mark.skipif(os.name == "nt", reason="POSIX process-group behavior is not verified on Windows")
async def test_canceling_stream_terminates_descendant_process_group(tmp_path: Path):
    registry = base.ProcessRegistry()
    ready_marker = tmp_path / "child-handler-ready"
    terminated_marker = tmp_path / "child-received-sigterm"
    child_code = (
        "import signal,time,pathlib; "
        f"signal.signal(signal.SIGTERM, lambda *_: pathlib.Path({str(terminated_marker)!r}).write_text('terminated')); "
        f"pathlib.Path({str(ready_marker)!r}).write_text('ready'); "
        "time.sleep(60)"
    )
    parent_code = (
        "import pathlib,subprocess,sys,time\n"
        f"child=subprocess.Popen([sys.executable, '-c', {child_code!r}])\n"
        f"deadline=time.monotonic()+5\n"
        f"ready=pathlib.Path({str(ready_marker)!r})\n"
        "while not ready.exists() and time.monotonic() < deadline:\n"
        "    time.sleep(0.01)\n"
        "print(child.pid, flush=True)\n"
        "time.sleep(60)\n"
    )
    ready = asyncio.Event()
    lines: list[str] = []
    stream = base.run_command_stream(
        [sys.executable, "-c", parent_code],
        timeout=30,
        task_id="cancel-tree",
        registry=registry,
    )
    consumer = asyncio.create_task(_consume(stream, ready, lines))
    await asyncio.wait_for(ready.wait(), timeout=8)
    assert len(lines) == 1 and lines[0].isdigit()
    assert ready_marker.read_text(encoding="utf-8") == "ready"

    consumer.cancel()
    with pytest.raises(asyncio.CancelledError):
        await consumer

    deadline = asyncio.get_running_loop().time() + 3
    while not terminated_marker.exists() and asyncio.get_running_loop().time() < deadline:
        await asyncio.sleep(0.05)
    assert terminated_marker.exists()
    assert terminated_marker.read_text(encoding="utf-8") == "terminated"
    assert not registry.is_running("cancel-tree")

@pytest.mark.asyncio
async def test_timeout_reaps_process_and_clears_registry(monkeypatch):
    registry = base.ProcessRegistry()
    spawned = []
    original_spawn = asyncio.create_subprocess_exec

    async def track_spawn(*args, **kwargs):
        proc = await original_spawn(*args, **kwargs)
        spawned.append(proc)
        return proc

    monkeypatch.setattr(base.asyncio, "create_subprocess_exec", track_spawn)

    async def consume():
        async for _ in base.run_command_stream(
            [sys.executable, "-c", "import time; time.sleep(60)"],
            timeout=0.1,
            task_id="timeout-live",
            registry=registry,
        ):
            pass

    with pytest.raises(base.AdapterError, match="执行超时"):
        await consume()

    assert spawned and spawned[0].returncode is not None
    assert not registry.is_running("timeout-live")
    assert "timeout-live" not in registry._procs


@pytest.mark.asyncio
async def test_registry_kill_reaps_a_running_stream_and_natural_exit_is_idempotent():
    registry = base.ProcessRegistry()
    ready = asyncio.Event()
    lines: list[str] = []
    stream = base.run_command_stream(
        [sys.executable, "-c", "import time; print('ready', flush=True); time.sleep(60)"],
        timeout=30,
        task_id="external-kill",
        registry=registry,
    )
    consumer = asyncio.create_task(_consume(stream, ready, lines))
    await asyncio.wait_for(ready.wait(), timeout=5)

    assert await registry.kill("external-kill") is True
    with pytest.raises(base.AdapterError, match="命令退出码"):
        await consumer
    assert not registry.is_running("external-kill")
    assert "external-kill" not in registry._procs
    assert await registry.kill("external-kill") is False


@pytest.mark.asyncio
@pytest.mark.skipif(os.name != "nt", reason="Windows taskkill /T process-tree behavior")
@pytest.mark.parametrize("stop_mode", ["stream_cancel", "registry_kill"])
async def test_windows_cancellation_stops_descendant_heartbeat(tmp_path: Path, stop_mode: str):
    registry = base.ProcessRegistry()
    ready_marker = tmp_path / f"{stop_mode}-child-ready"
    heartbeat = tmp_path / f"{stop_mode}-child-heartbeat"

    child_code = (
        "import pathlib,time\n"
        f"ready=pathlib.Path({str(ready_marker)!r})\n"
        f"beat=pathlib.Path({str(heartbeat)!r})\n"
        "beat.write_text('x', encoding='utf-8')\n"
        "ready.write_text('ready', encoding='utf-8')\n"
        "while True:\n"
        "    with beat.open('a', encoding='utf-8') as stream: stream.write('x')\n"
        "    time.sleep(0.05)\n"
    )
    parent_code = (
        "import pathlib,subprocess,sys,time\n"
        f"child=subprocess.Popen([sys.executable, '-c', {child_code!r}])\n"
        f"ready=pathlib.Path({str(ready_marker)!r})\n"
        "deadline=time.monotonic()+8\n"
        "ready_value=None\n"
        "while time.monotonic()<deadline:\n"
        "    try:\n"
        "        ready_value=ready.read_text(encoding='utf-8')\n"
        "    except (FileNotFoundError,OSError):\n"
        "        ready_value=None\n"
        "    if ready_value=='ready': break\n"
        "    time.sleep(0.02)\n"
        "if ready_value!='ready': raise SystemExit('child did not publish a complete ready marker')\n"
        "print(child.pid, flush=True)\n"
        "time.sleep(60)\n"
    )

    ready = asyncio.Event()
    lines: list[str] = []
    stream = base.run_command_stream(
        [sys.executable, "-c", parent_code],
        timeout=30,
        task_id=f"windows-tree-{stop_mode}",
        registry=registry,
    )
    consumer = asyncio.create_task(_consume(stream, ready, lines))
    await asyncio.wait_for(ready.wait(), timeout=12)
    assert len(lines) == 1 and lines[0].isdigit()
    assert ready_marker.read_text(encoding="utf-8") == "ready"

    if stop_mode == "stream_cancel":
        consumer.cancel()
        with pytest.raises(asyncio.CancelledError):
            await consumer
    else:
        assert await registry.kill(f"windows-tree-{stop_mode}") is True
        with pytest.raises(base.AdapterError, match="命令退出码"):
            await consumer

    deadline = asyncio.get_running_loop().time() + 5
    while not heartbeat.exists() and asyncio.get_running_loop().time() < deadline:
        await asyncio.sleep(0.05)
    assert heartbeat.exists(), "descendant must have started its heartbeat before stop"
    size_after_stop = heartbeat.stat().st_size
    await asyncio.sleep(0.35)
    assert heartbeat.stat().st_size == size_after_stop, (
        "descendant process continued writing after Windows process-tree termination"
    )
    assert not registry.is_running(f"windows-tree-{stop_mode}")
