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
@pytest.mark.parametrize("status_code", [400, 401, 403, 404])
async def test_remote_polling_does_not_retry_non_transient_http_status(monkeypatch, status_code):
    import a2a_hub.adapters.remote_a2a as remote_module
    from a2a_hub.adapters.base import AdapterError

    class _BadRequestResponse:
        def raise_for_status(self):
            request = remote_module.httpx.Request("POST", "https://remote.example/a2a")
            response = remote_module.httpx.Response(status_code, request=request)
            raise remote_module.httpx.HTTPStatusError(
                f"non-retryable HTTP {status_code}", request=request, response=response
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

    with pytest.raises(AdapterError, match=f"HTTP {status_code}"):
        async for _ in adapter.execute(context):
            pass

    assert len(client.calls) == 2


@pytest.mark.asyncio
async def test_remote_poll_retry_backoff_cannot_exceed_poll_deadline(monkeypatch):
    import asyncio
    import a2a_hub.adapters.remote_a2a as remote_module
    from a2a_hub.adapters.base import AdapterError

    delays = []
    request_timeouts = []
    loop = asyncio.get_running_loop()
    fake_now = [loop.time()]
    deadline = fake_now[0] + 0.02

    # Use a deterministic monotonic clock: real 20ms sleeps are shorter than
    # Windows timer resolution and can make this deadline test flaky.
    monkeypatch.setattr(loop, "time", lambda: fake_now[0])

    async def advance_sleep(delay):
        delays.append(delay)
        fake_now[0] += delay

    async def immediate_wait_for(awaitable, timeout):
        request_timeouts.append(timeout)
        return await awaitable

    class _BadGatewayResponse:
        def raise_for_status(self):
            request = remote_module.httpx.Request("POST", "https://remote.example/a2a")
            response = remote_module.httpx.Response(503, request=request)
            raise remote_module.httpx.HTTPStatusError(
                "gateway unavailable", request=request, response=response
            )

    client = _Client([_BadGatewayResponse(), _BadGatewayResponse()])
    spec = AgentSpec(
        id="remote-deadline",
        name="Remote Deadline",
        type="remote_a2a",
        config={"url": "https://remote.example/a2a", "stream": False,
                "poll_interval": 1.0, "poll_timeout": 0.05, "poll_retries": 5},
    )
    adapter = RemoteA2AAdapter(spec)
    context = TaskContext(
        task=Task(), message=Message.user("respect poll deadline"), adapter=adapter
    )
    monkeypatch.setattr(remote_module.asyncio, "sleep", advance_sleep)
    monkeypatch.setattr(remote_module.asyncio, "wait_for", immediate_wait_for)

    with pytest.raises(AdapterError, match="轮询时限"):
        await adapter._get_remote_task_with_retry(
            client, {}, context, "remote-deadline-task", deadline
        )

    assert len(client.calls) == 1
    assert len(delays) == 1
    assert delays == pytest.approx([0.02])
    assert request_timeouts == pytest.approx([0.02])
    assert fake_now[0] >= deadline


@pytest.mark.asyncio
@pytest.mark.parametrize("status_code", [429, 500, 502, 503, 504])
async def test_remote_polling_retries_transient_http_status(monkeypatch, status_code):
    import a2a_hub.adapters.remote_a2a as remote_module

    async def no_sleep(_delay):
        return None

    monkeypatch.setattr(remote_module.asyncio, "sleep", no_sleep)

    class _TransientResponse:
        def raise_for_status(self):
            request = remote_module.httpx.Request("POST", "https://remote.example/a2a")
            response = remote_module.httpx.Response(status_code, request=request)
            raise remote_module.httpx.HTTPStatusError(
                f"transient HTTP {status_code}", request=request, response=response
            )

    client = _Client([
        {"result": {"kind": "task", "id": "retry-transient",
                    "status": {"state": "submitted"}}},
        _TransientResponse(),
        {"result": {"kind": "task", "id": "retry-transient",
                    "status": {"state": "completed"}}},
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
        id=f"remote-retry-{status_code}",
        name="Remote Retry Transient",
        type="remote_a2a",
        config={"url": "https://remote.example/a2a", "stream": False,
                "poll_interval": 0.01, "poll_timeout": 1, "poll_retries": 1},
    )
    adapter = RemoteA2AAdapter(spec)
    context = TaskContext(
        task=Task(), message=Message.user("retry transient status"), adapter=adapter
    )

    events = [event async for event in adapter.execute(context)]

    assert [call["method"] for call in client.calls] == [
        "message/send", "tasks/get", "tasks/get"
    ]
    assert any(getattr(event, "final", False) for event in events)


@pytest.mark.parametrize(
    ("configured_retries", "expected_retries"),
    [(-1, 0), (0, 0), (1, 1), (5, 5), (99, 5)],
)
async def test_remote_poll_retry_configuration_is_clamped(
    configured_retries, expected_retries
):
    spec = AgentSpec(
        id="remote-retry-cap",
        name="Remote Retry Cap",
        type="remote_a2a",
        config={"url": "https://remote.example/a2a", "poll_retries": configured_retries},
    )
    adapter = RemoteA2AAdapter(spec)
    assert adapter.poll_retries == expected_retries


@pytest.mark.asyncio
async def test_remote_poll_retry_backoff_per_attempt_is_capped_at_five_seconds(monkeypatch):
    import asyncio
    import a2a_hub.adapters.remote_a2a as remote_module

    delays = []

    async def record_sleep(delay):
        delays.append(delay)

    monkeypatch.setattr(remote_module.asyncio, "sleep", record_sleep)

    class _BadGatewayResponse:
        def raise_for_status(self):
            request = remote_module.httpx.Request("POST", "https://remote.example/a2a")
            response = remote_module.httpx.Response(503, request=request)
            raise remote_module.httpx.HTTPStatusError(
                "gateway unavailable", request=request, response=response
            )

    client = _Client([
        _BadGatewayResponse(), _BadGatewayResponse(), _BadGatewayResponse(),
        _BadGatewayResponse(), _BadGatewayResponse(),
        {"result": {"kind": "task", "id": "retry-backoff-cap",
                    "status": {"state": "completed"}}},
    ])
    spec = AgentSpec(
        id="remote-backoff-cap",
        name="Remote Backoff Cap",
        type="remote_a2a",
        config={"url": "https://remote.example/a2a", "poll_interval": 10,
                "poll_timeout": 60, "poll_retries": 5},
    )
    adapter = RemoteA2AAdapter(spec)
    context = TaskContext(
        task=Task(), message=Message.user("cap retry delay"), adapter=adapter
    )

    result = await adapter._get_remote_task_with_retry(
        client, {}, context, "remote-backoff-cap-task",
        asyncio.get_running_loop().time() + 100,
    )

    assert result["result"]["status"]["state"] == "completed"
    assert len(client.calls) == 6
    assert delays == [5.0, 5.0, 5.0, 5.0, 5.0]
