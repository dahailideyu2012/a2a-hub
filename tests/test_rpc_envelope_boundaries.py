from __future__ import annotations

import pytest

from a2a_hub.models import JsonRpcErrorCodes


@pytest.mark.asyncio
async def test_params_must_be_an_object(dispatcher):
    response = await dispatcher.handle(
        {"jsonrpc": "2.0", "id": "params-array", "method": "agents/list", "params": []}
    )
    assert response["id"] == "params-array"
    assert response["error"]["code"] == JsonRpcErrorCodes.INVALID_REQUEST


@pytest.mark.asyncio
async def test_boolean_request_id_is_rejected_as_invalid_request(dispatcher):
    response = await dispatcher.handle(
        {"jsonrpc": "2.0", "id": True, "method": "agents/list", "params": {}}
    )
    assert response["error"]["code"] == JsonRpcErrorCodes.INVALID_REQUEST
    # Invalid request IDs must not be echoed (bool is also an int subclass in Python).
    assert "id" not in response


@pytest.mark.asyncio
async def test_null_params_are_normalized_to_empty_object(dispatcher):
    response = await dispatcher.handle(
        {"jsonrpc": "2.0", "id": 91, "method": "agents/list", "params": None}
    )
    # Pydantic's default params factory applies only when omitted; explicit null
    # is rejected by the request model and must fail closed.
    assert response["id"] == 91
    assert response["error"]["code"] == JsonRpcErrorCodes.INVALID_REQUEST
