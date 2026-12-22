"""Remote A2A asynchronous task polling contract tests."""

from __future__ import annotations

import pytest

from a2a_hub.adapters.base import TaskContext
from a2a_hub.adapters.remote_a2a import RemoteA2AAdapter
from a2a_hub.config import AgentSpec
from a2a_hub.models import Message, Task, TaskState


class _Response:
    def __init__(self, payload):
        self._payload = payload

    def raise_for_status(self):
        return None

    def json(self):
        return self._payload


class _Client:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def post(self, url, headers=None, json=None):
        self.calls.append(json)
        response = self.responses.pop(0)
        if isinstance(response, BaseException):
            raise response
        return response if hasattr(response, "raise_for_status") else _Response(response)


@pytest.mark.asyncio
async def test_remote_send_polls_tasks_get_until_terminal(monkeypatch):
    import a2a_hub.adapters.remote_a2a as remote_module

    client = _Client([
        {
            "jsonrpc": "2.0",
            "id": "req-local",
            "result": {
                "kind": "task",
                "id": "remote-task-1",
                "status": {"state": "submitted"},
            },
        },
        {
            "jsonrpc": "2.0",
            "id": "poll-local",
            "result": {
                "kind": "task",
                "id": "remote-task-1",
                "status": {
                    "state": "completed",
                    "message": {
                        "role": "agent",
                        "parts": [{"kind": "text", "text": "finished"}],
                    },
                },
                "artifacts": [{
                    "name": "result",
                    "parts": [{"kind": "text", "text": "remote result"}],
                }],
            },
        },
    ])

    class _ClientFactory:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return await client.__aenter__()

        async def __aexit__(self, *args):
            return await client.__aexit__(*args)

    monkeypatch.setattr(remote_module.httpx, "AsyncClient", _ClientFactory)
    spec = AgentSpec(
        id="remote",
        name="Remote",
        type="remote_a2a",
        config={
            "url": "https://remote.example/a2a",
            "stream": False,
            "poll_interval": 0.05,
            "poll_timeout": 1,
        },
    )
    adapter = RemoteA2AAdapter(spec)
    task = Task()
    message = Message.user("run remote job")
    context = TaskContext(task=task, message=message, adapter=adapter)

    events = [event async for event in adapter.execute(context)]

    assert [call["method"] for call in client.calls] == ["message/send", "tasks/get"]
    assert client.calls[1]["params"] == {"id": "remote-task-1"}
    assert task.status.state == TaskState.COMPLETED
    assert task.metadata["remoteTaskId"] == "remote-task-1"
    assert "remote result" in task.final_text()
    assert any(getattr(event, "final", False) for event in events)


@pytest.mark.asyncio
async def test_remote_send_rejects_tasks_get_rpc_error(monkeypatch):
    import a2a_hub.adapters.remote_a2a as remote_module
    from a2a_hub.adapters.base import AdapterError

    client = _Client([
        {"result": {"kind": "task", "id": "remote-task-2", "status": {"state": "working"}}},
        {"error": {"code": -32001, "message": "task not found"}},
    ])

    class _ClientFactory:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return await client.__aenter__()

        async def __aexit__(self, *args):
            return await client.__aexit__(*args)

    monkeypatch.setattr(remote_module.httpx, "AsyncClient", _ClientFactory)
    spec = AgentSpec(
        id="remote-error",
        name="Remote Error",
        type="remote_a2a",
        config={
            "url": "https://remote.example/a2a",
            "stream": False,
            "poll_interval": 0.05,
            "poll_timeout": 1,
        },
    )
    adapter = RemoteA2AAdapter(spec)
    task = Task()
    message = Message.user("run remote job")
    context = TaskContext(task=task, message=message, adapter=adapter)

    with pytest.raises(AdapterError, match="tasks/get 错误"):
        async for _ in adapter.execute(context):
            pass


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("remote_state", "expected_final"),
    [
        ("failed", True),
        ("canceled", True),
        ("rejected", True),
        ("input-required", False),
        ("auth-required", False),
    ],
)
async def test_remote_initial_non_success_states_are_not_overwritten(
    monkeypatch, remote_state, expected_final
):
    import a2a_hub.adapters.remote_a2a as remote_module

    client = _Client([{
        "result": {
            "kind": "task",
            "id": "remote-terminal",
            "status": {"state": remote_state},
        }
    }])

    class _ClientFactory:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return await client.__aenter__()

        async def __aexit__(self, *args):
            return await client.__aexit__(*args)

    monkeypatch.setattr(remote_module.httpx, "AsyncClient", _ClientFactory)
    spec = AgentSpec(
        id="remote-terminal",
        name="Remote Terminal",
        type="remote_a2a",
        config={"url": "https://remote.example/a2a", "stream": False},
    )
    adapter = RemoteA2AAdapter(spec)
    task = Task()
    context = TaskContext(task=task, message=Message.user("run remote job"), adapter=adapter)

    events = [event async for event in adapter.execute(context)]

    assert task.status.state == TaskState(remote_state)
    status_events = [event for event in events if getattr(event, "kind", None) == "status-update"]
    assert len([event for event in status_events if event.final]) == (1 if expected_final else 0)
    assert len(client.calls) == 1


@pytest.mark.asyncio
async def test_remote_unknown_task_state_is_rejected(monkeypatch):
    import a2a_hub.adapters.remote_a2a as remote_module
    from a2a_hub.adapters.base import AdapterError

    client = _Client([{
        "result": {
            "kind": "task",
            "id": "remote-unknown",
            "status": {"state": "weird-state"},
        }
    }])

    class _ClientFactory:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return await client.__aenter__()

        async def __aexit__(self, *args):
            return await client.__aexit__(*args)

    monkeypatch.setattr(remote_module.httpx, "AsyncClient", _ClientFactory)
    spec = AgentSpec(
        id="remote-unknown",
        name="Remote Unknown",
        type="remote_a2a",
        config={"url": "https://remote.example/a2a", "stream": False},
    )
    adapter = RemoteA2AAdapter(spec)
    task = Task()
    context = TaskContext(task=task, message=Message.user("run remote job"), adapter=adapter)

    with pytest.raises(AdapterError, match="未知状态"):
        async for _ in adapter.execute(context):
            pass


@pytest.mark.asyncio
@pytest.mark.parametrize("remote_state", ["weird-state", "UNKNOWN", ""])
async def test_remote_polling_rejects_unknown_task_state(monkeypatch, remote_state):
    import a2a_hub.adapters.remote_a2a as remote_module
    from a2a_hub.adapters.base import AdapterError

    client = _Client([
        {"result": {"kind": "task", "id": "remote-poll-unknown",
                    "status": {"state": "submitted"}}},
        {"result": {"kind": "task", "id": "remote-poll-unknown",
                    "status": {"state": remote_state}}},
    ])

    class _ClientFactory:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return await client.__aenter__()

        async def __aexit__(self, *args):
            return await client.__aexit__(*args)

    monkeypatch.setattr(remote_module.httpx, "AsyncClient", _ClientFactory)
    spec = AgentSpec(
        id="remote-poll-unknown",
        name="Remote Poll Unknown",
        type="remote_a2a",
        config={"url": "https://remote.example/a2a", "stream": False,
                "poll_interval": 0.05, "poll_timeout": 1},
    )
    adapter = RemoteA2AAdapter(spec)
    task = Task()
    context = TaskContext(task=task, message=Message.user("poll remote job"), adapter=adapter)

    with pytest.raises(AdapterError, match="未知状态"):
        async for _ in adapter.execute(context):
            pass

    assert [call["method"] for call in client.calls] == ["message/send", "tasks/get"]


@pytest.mark.asyncio
@pytest.mark.parametrize("remote_state", ["input-required", "auth-required"])
async def test_remote_polling_wait_states_preserve_artifacts(monkeypatch, remote_state):
    import a2a_hub.adapters.remote_a2a as remote_module

    client = _Client([
        {"result": {"kind": "task", "id": "remote-poll-wait",
                    "status": {"state": "submitted"}}},
        {"result": {
            "kind": "task",
            "id": "remote-poll-wait",
            "status": {
                "state": remote_state,
                "message": {"role": "agent", "parts": [
                    {"kind": "text", "text": "waiting for user action"}
                ]},
            },
            "artifacts": [{
                "name": "checkpoint",
                "parts": [{"kind": "text", "text": "checkpoint artifact"}],
            }],
        }},
    ])

    class _ClientFactory:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return await client.__aenter__()

        async def __aexit__(self, *args):
            return False

    monkeypatch.setattr(remote_module.httpx, "AsyncClient", _ClientFactory)
    spec = AgentSpec(
        id="remote-poll-wait",
        name="Remote Poll Wait",
        type="remote_a2a",
        config={"url": "https://remote.example/a2a", "stream": False,
                "poll_interval": 0.05, "poll_timeout": 1},
    )
    adapter = RemoteA2AAdapter(spec)
    task = Task()
    context = TaskContext(task=task, message=Message.user("poll remote job"), adapter=adapter)

    events = [event async for event in adapter.execute(context)]

    assert task.status.state == TaskState(remote_state)
    status_events = [
        event for event in events
        if getattr(event, "kind", None) == "status-update"
    ]
    assert not any(event.final for event in status_events)
    assert "checkpoint artifact" in task.final_text()
    assert any(
        getattr(event, "kind", None) == "artifact-update"
        for event in events
    )
    assert [call["method"] for call in client.calls] == ["message/send", "tasks/get"]



@pytest.mark.asyncio
async def test_remote_polling_retries_transient_transport_error(monkeypatch):
    import a2a_hub.adapters.remote_a2a as remote_module

    async def no_sleep(_delay):
        return None

    monkeypatch.setattr(remote_module.asyncio, "sleep", no_sleep)
    client = _Client([
        {"result": {"kind": "task", "id": "retry-task",
                    "status": {"state": "submitted"}}},
        remote_module.httpx.ConnectError("temporary connection reset"),
        {"result": {"kind": "task", "id": "retry-task",
                    "status": {"state": "completed"}}},
    ])

    class _ClientFactory:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return await client.__aenter__()

        async def __aexit__(self, *args):
            return await client.__aexit__(*args)

    monkeypatch.setattr(remote_module.httpx, "AsyncClient", _ClientFactory)
    spec = AgentSpec(
        id="remote-retry",
        name="Remote Retry",
        type="remote_a2a",
        config={"url": "https://remote.example/a2a", "stream": False,
                "poll_interval": 0.01, "poll_timeout": 1, "poll_retries": 2},
    )
    adapter = RemoteA2AAdapter(spec)
    task = Task()
    context = TaskContext(task=task, message=Message.user("retry remote job"), adapter=adapter)

    events = [event async for event in adapter.execute(context)]

    assert len(client.calls) == 3
    assert [call["method"] for call in client.calls] == [
        "message/send", "tasks/get", "tasks/get"
    ]
    assert task.status.state == TaskState.COMPLETED
    assert any(getattr(event, "final", False) for event in events)


@pytest.mark.asyncio
async def test_remote_polling_stops_after_bounded_transport_retries(monkeypatch):
    import a2a_hub.adapters.remote_a2a as remote_module
    from a2a_hub.adapters.base import AdapterError

    async def no_sleep(_delay):
        return None

    monkeypatch.setattr(remote_module.asyncio, "sleep", no_sleep)
    client = _Client([
        {"result": {"kind": "task", "id": "retry-exhausted",
                    "status": {"state": "submitted"}}},
        remote_module.httpx.ConnectError("temporary 1"),
        remote_module.httpx.ConnectError("temporary 2"),
        remote_module.httpx.ConnectError("temporary 3"),
    ])

    class _ClientFactory:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return await client.__aenter__()

        async def __aexit__(self, *args):
            return await client.__aexit__(*args)

    monkeypatch.setattr(remote_module.httpx, "AsyncClient", _ClientFactory)
    spec = AgentSpec(
        id="remote-retry-exhausted",
        name="Remote Retry Exhausted",
        type="remote_a2a",
        config={"url": "https://remote.example/a2a", "stream": False,
                "poll_interval": 0.01, "poll_timeout": 1, "poll_retries": 2},
    )
    adapter = RemoteA2AAdapter(spec)
    context = TaskContext(
        task=Task(), message=Message.user("retry remote job"), adapter=adapter
    )

    with pytest.raises(AdapterError, match="轮询失败"):
        async for _ in adapter.execute(context):
            pass

    assert len(client.calls) == 4
    assert all(call["method"] == "tasks/get" for call in client.calls[1:])


@pytest.mark.asyncio
async def test_remote_polling_does_not_retry_non_transient_http_status(monkeypatch):
    import a2a_hub.adapters.remote_a2a as remote_module
    from a2a_hub.adapters.base import AdapterError

    class _BadRequestResponse:
        status_code = 400

        def raise_for_status(self):
            request = remote_module.httpx.Request("POST", "https://remote.example/a2a")
            response = remote_module.httpx.Response(400, request=request)
            raise remote_module.httpx.HTTPStatusError(
                "bad request", request=request, response=response
            )

    client = _Client([
        {"result": {"kind": "task", "id": "no-retry",
                    "status": {"state": "submitted"}}},
        _BadRequestResponse(),
    ])

    class _ClientFactory:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return await client.__aenter__()

        async def __aexit__(self, *args):
            return await client.__aexit__(*args)

    monkeypatch.setattr(remote_module.httpx, "AsyncClient", _ClientFactory)
    spec = AgentSpec(
        id="remote-no-retry",
        name="Remote No Retry",
        type="remote_a2a",
        config={"url": "https://remote.example/a2a", "stream": False,
                "poll_interval": 0.01, "poll_timeout": 1, "poll_retries": 2},
    )
    adapter = RemoteA2AAdapter(spec)
    context = TaskContext(
        task=Task(), message=Message.user("do not retry 400"), adapter=adapter
    )

    with pytest.raises(AdapterError, match="HTTP 400"):
        async for _ in adapter.execute(context):
            pass

    assert len(client.calls) == 2


@pytest.mark.asyncio
async def test_input_required_remote_task_can_be_continued_without_creating_a_new_task(monkeypatch):
    import a2a_hub.adapters.remote_a2a as remote_module

    client = _Client([{
        "jsonrpc": "2.0",
        "id": "continue-local",
        "result": {
            "kind": "task",
            "id": "remote-task-input",
            "status": {"state": "completed"},
            "artifacts": [{"name": "answer", "parts": [{"kind": "text", "text": "continued"}]}],
        },
    }])

    class _ClientFactory:
        def __init__(self, *args, **kwargs):
            pass
        async def __aenter__(self):
            return await client.__aenter__()
        async def __aexit__(self, *args):
            return await client.__aexit__(*args)

    monkeypatch.setattr(remote_module.httpx, "AsyncClient", _ClientFactory)
    spec = AgentSpec(
        id="remote-input", name="Remote Input", type="remote_a2a",
        config={"url": "https://remote.example/a2a", "stream": False},
    )
    adapter = RemoteA2AAdapter(spec)
    task = Task()
    context = TaskContext(task=task, message=Message.user("approve"), adapter=adapter,
                          metadata={"remoteTaskId": "remote-task-input", "continuationInput": "Here is the missing information"})

    events = [event async for event in adapter.execute(context)]

    assert len(client.calls) == 1
    assert client.calls[0]["method"] == "message/send"
    assert client.calls[0]["params"]["message"]["taskId"] == "remote-task-input"
    assert client.calls[0]["params"]["metadata"]["continuation"] is True
    assert task.status.state == TaskState.COMPLETED
    assert "continued" in task.final_text()
    assert events


@pytest.mark.asyncio
async def test_remote_continuation_rejects_task_id_mismatch_and_invalid_input(monkeypatch):
    import a2a_hub.adapters.remote_a2a as remote_module
    from a2a_hub.adapters.base import AdapterError

    client = _Client([{"result": {"kind": "task", "id": "another-task", "status": {"state": "working"}}}])

    class _ClientFactory:
        def __init__(self, *args, **kwargs):
            pass
        async def __aenter__(self):
            return await client.__aenter__()
        async def __aexit__(self, *args):
            return await client.__aexit__(*args)

    monkeypatch.setattr(remote_module.httpx, "AsyncClient", _ClientFactory)
    spec = AgentSpec(id="remote-input", name="Remote Input", type="remote_a2a",
                     config={"url": "https://remote.example/a2a", "stream": False})
    adapter = RemoteA2AAdapter(spec)
    context = TaskContext(task=Task(), message=Message.user("reply"), adapter=adapter)
    with pytest.raises(AdapterError, match="Task ID"):
        async for _ in adapter.continue_task(context, "remote-task-input", "continue"):
            pass
    with pytest.raises(AdapterError, match="续接输入"):
        async for _ in adapter.continue_task(context, "remote-task-input", " "):
            pass
