"""Remote A2A redirect rejection security contract tests."""

import pytest

from a2a_hub.adapters.base import AdapterError, TaskContext
from a2a_hub.adapters.remote_a2a import RemoteA2AAdapter
from a2a_hub.config import AgentSpec
from a2a_hub.models import Message, Task


class _RedirectResponse:
    status_code = 302

    def raise_for_status(self):
        return None

    def json(self):
        return {"name": "must-not-be-used"}


class _Client:
    def __init__(self, response, calls, options):
        self.response = response
        self.calls = calls
        self.options = options

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def get(self, url, headers=None):
        self.calls.append(("GET", url))
        return self.response

    async def post(self, url, headers=None, json=None):
        self.calls.append(("POST", url, json))
        return self.response


def _adapter(stream=False):
    return RemoteA2AAdapter(AgentSpec(
        id="redirect-target",
        name="Redirect Target",
        type="remote_a2a",
        config={"url": "https://remote.example/a2a", "stream": stream},
    ))


@pytest.mark.asyncio
async def test_agent_card_redirect_is_rejected_without_following_or_fallback(monkeypatch):
    import a2a_hub.adapters.remote_a2a as remote_module

    calls = []
    options = []

    def factory(*args, **kwargs):
        options.append(kwargs)
        return _Client(_RedirectResponse(), calls, options)

    monkeypatch.setattr(remote_module.httpx, "AsyncClient", factory)
    adapter = _adapter()

    with pytest.raises(AdapterError, match="重定向"):
        await adapter.fetch_card()

    assert calls == [("GET", "https://remote.example/a2a/.well-known/agent.json")]
    assert options == [{"timeout": 15, "follow_redirects": False}]
    assert adapter._remote_card == {}


@pytest.mark.asyncio
async def test_remote_task_redirect_is_rejected_before_response_body_is_used(monkeypatch):
    import a2a_hub.adapters.remote_a2a as remote_module

    calls = []
    options = []

    def factory(*args, **kwargs):
        options.append(kwargs)
        return _Client(_RedirectResponse(), calls, options)

    monkeypatch.setattr(remote_module.httpx, "AsyncClient", factory)
    adapter = _adapter(stream=False)
    context = TaskContext(task=Task(), message=Message.user("run"), adapter=adapter)

    with pytest.raises(AdapterError, match="重定向"):
        _ = [event async for event in adapter.execute(context)]

    assert len(calls) == 1
    assert calls[0][0:2] == ("POST", "https://remote.example/a2a")
    assert options == [{"timeout": 300.0, "follow_redirects": False}]
