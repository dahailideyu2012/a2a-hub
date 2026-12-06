from __future__ import annotations

import pytest

from a2a_hub.adapters.base import BaseAdapter, TaskContext
from a2a_hub.config import AgentSpec
from a2a_hub.models import Message, Task, TaskState


class _ExplodingAdapter(BaseAdapter):
    type = "test-exploding"

    async def execute(self, ctx: TaskContext):
        raise RuntimeError("synthetic adapter failure")
        yield  # pragma: no cover


@pytest.mark.asyncio
async def test_unexpected_adapter_exception_becomes_terminal_failed_event():
    adapter = _ExplodingAdapter(AgentSpec(id="exploder", name="Exploder", type="echo"))
    task = Task()
    context = TaskContext(task=task, message=Message.user("probe"), adapter=adapter)

    events = [event async for event in adapter.run(context)]

    assert events[0].status.state == TaskState.WORKING
    assert events[-1].status.state == TaskState.FAILED
    assert events[-1].final is True
    assert task.status.state == TaskState.FAILED
    assert "RuntimeError: synthetic adapter failure" in task.status.message.text()
