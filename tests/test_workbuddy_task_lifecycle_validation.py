from __future__ import annotations

import hashlib
import time

import pytest

import workbuddy_mcp_server as server


@pytest.fixture(autouse=True)
def clean_leases(monkeypatch):
    with server.LEASES_LOCK:
        server.LEASES.clear()
    server.HANDSHAKE_READY = False
    server.HANDSHAKE_CACHE_KEY = None
    server.LAST_RECOVERY_SNAPSHOT = None
    monkeypatch.setenv("A2A_WORKBUDDY_HUB_URL", "https://hub.example.test")
    monkeypatch.setenv("A2A_WORKBUDDY_CONNECTOR_TOKEN", "x" * 48)
    monkeypatch.setenv("A2A_WORKBUDDY_CONNECTOR_ID", "workbuddy-personal")
    yield
    with server.LEASES_LOCK:
        server.LEASES.clear()
    server.HANDSHAKE_READY = False
    server.HANDSHAKE_CACHE_KEY = None
    server.LAST_RECOVERY_SNAPSHOT = None


def seed(task_id="task-validation", expires_in=120):
    with server.LEASES_LOCK:
        server.LEASES[task_id] = {
            "lease_token": "private-lease-material",
            "lease_version": 3,
            "lease_expires_at": time.time() + expires_in,
        }


@pytest.mark.parametrize("bad_task_id", [None, 7, "", "   ", "bad\nkey", "x" * 129])
@pytest.mark.parametrize(
    "tool_name,extra",
    [
        ("workbuddy_start_task", {}),
        ("workbuddy_renew_task", {}),
        ("workbuddy_progress_task", {"sequence": 1, "message": "ok"}),
        ("workbuddy_submit_result", {"state": "completed", "output": "ok"}),
    ],
)
def test_t173_lifecycle_tools_reject_invalid_task_ids_before_network(
    monkeypatch, bad_task_id, tool_name, extra
):
    # Seed even malformed IDs so a missing validator cannot be masked by
    # the downstream "no active lease" guard. The validator must reject first.
    seed(bad_task_id)
    calls = []
    monkeypatch.setattr(
        server, "_post",
        lambda path, payload: calls.append((path, payload)) or {},
    )
    result = server.call_tool(tool_name, {"task_id": bad_task_id, **extra})
    assert result["isError"] is True
    assert calls == []


@pytest.mark.parametrize("sequence", [None, True, False, 0, -1, 1.5, "1"])
def test_t175_progress_rejects_invalid_sequence_before_network(monkeypatch, sequence):
    seed()
    calls = []
    monkeypatch.setattr(
        server, "_post",
        lambda path, payload: calls.append((path, payload)) or {},
    )
    result = server.call_tool(
        "workbuddy_progress_task",
        {"task_id": "task-validation", "sequence": sequence, "message": "checkpoint"},
    )
    assert result["isError"] is True
    assert calls == []


@pytest.mark.parametrize("message", [None, "", "x" * 4001, 123])
def test_t175_progress_rejects_invalid_message_before_network(monkeypatch, message):
    seed()
    calls = []
    monkeypatch.setattr(
        server, "_post",
        lambda path, payload: calls.append((path, payload)) or {},
    )
    result = server.call_tool(
        "workbuddy_progress_task",
        {"task_id": "task-validation", "sequence": 1, "message": message},
    )
    assert result["isError"] is True
    assert calls == []


@pytest.mark.parametrize("expires_at", [float("nan"), float("inf"), float("-inf"), True, "9999999999", 1, 10 ** 400])
def test_t174_renew_rejects_nonfinite_or_invalid_expiry_without_mutating_lease(
    monkeypatch, expires_at
):
    seed()
    old_expiry = server.LEASES["task-validation"]["lease_expires_at"]
    calls = []
    monkeypatch.setattr(
        server, "_post",
        lambda path, payload: calls.append((path, payload)) or {"lease_expires_at": expires_at},
    )
    result = server.call_tool("workbuddy_renew_task", {"task_id": "task-validation"})
    assert result["isError"] is True
    assert len(calls) == 1
    assert server.LEASES["task-validation"]["lease_expires_at"] == old_expiry


@pytest.mark.parametrize(
    "bad_args",
    [
        {"state": "running", "output": "done"},
        {"state": "completed", "output": None},
        {"state": "completed", "output": "x" * 20001},
        {"state": "completed", "output": "done", "result_key": "short"},
        {"state": "completed", "output": "done", "result_key": "x" * 129},
        {"state": "completed", "output": "done", "result_key": 12345678},
    ],
)
def test_t176_result_rejects_invalid_payload_before_network_and_keeps_lease(
    monkeypatch, bad_args
):
    seed()
    calls = []
    monkeypatch.setattr(
        server, "_post",
        lambda path, payload: calls.append((path, payload)) or {"accepted": True},
    )
    result = server.call_tool(
        "workbuddy_submit_result",
        {"task_id": "task-validation", **bad_args},
    )
    assert result["isError"] is True
    assert calls == []
    assert "task-validation" in server.LEASES


def test_t176_long_task_id_uses_bounded_stable_default_result_key(monkeypatch):
    task_id = "t" * 128
    seed(task_id)
    calls = []
    monkeypatch.setattr(
        server, "_post",
        lambda path, payload: calls.append((path, payload.copy())) or {
            "task": {"id": task_id, "status": {"state": "completed"}},
            "idempotent_replay": False,
        },
    )
    result = server.call_tool(
        "workbuddy_submit_result",
        {"task_id": task_id, "state": "completed", "output": "done"},
    )
    assert result["isError"] is False
    result_key = calls[0][1]["result_key"]
    assert 8 <= len(result_key) <= 128
    assert result_key == "wb-result-" + hashlib.sha256(task_id.encode()).hexdigest()
    assert task_id not in server.LEASES



# T177 — claim filters are rejected locally before handshake or claim.
@pytest.mark.parametrize("agent_ids", [[], ["bad id"], ["../escape"], ["x" * 65], ["echo", "echo"], "echo", [None]])
def test_t177_claim_rejects_invalid_agent_filters_before_network(monkeypatch, agent_ids):
    calls = []
    monkeypatch.setattr(server, "_post", lambda path, payload: calls.append(path) or {})
    result = server.call_tool("workbuddy_claim_task", {"agent_ids": agent_ids})
    assert result["isError"] is True
    assert calls == []


@pytest.mark.parametrize("lease_seconds", [True, False, 14, 901, 1.5, "60", 0])
def test_t177_claim_rejects_invalid_lease_seconds_before_network(monkeypatch, lease_seconds):
    calls = []
    monkeypatch.setattr(server, "_post", lambda path, payload: calls.append(path) or {})
    result = server.call_tool("workbuddy_claim_task", {"lease_seconds": lease_seconds})
    assert result["isError"] is True
    assert calls == []


def test_t177_claim_accepts_valid_filters_and_sends_normalized_payload(monkeypatch):
    calls = []
    task = {"id": "task-claim-valid", "agentId": "echo", "status": {"state": "submitted"}, "history": []}
    def fake_post(path, payload):
        calls.append((path, payload.copy()))
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        return {"claimed": False}
    monkeypatch.setattr(server, "_post", fake_post)
    result = server.call_tool("workbuddy_claim_task", {"agent_ids": ["echo", "codex"], "lease_seconds": 60})
    assert result["isError"] is False
    assert [path for path, _ in calls] == ["handshake", "claim"]
    assert calls[1][1] == {"agent_ids": ["echo", "codex"], "lease_seconds": 60}


# T178 — claim receipts must use strict, bounded lease fields and task identity.
@pytest.mark.parametrize("expiry", [True, False, "9999999999", float("nan"), float("inf"), float("-inf"), 1, 10 ** 400])
def test_t178_claim_rejects_invalid_expiry_receipts_without_storing_lease(monkeypatch, expiry):
    def fake_post(path, payload):
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        return {
            "claimed": True,
            "task": {"id": "task-claim-invalid", "history": []},
            "lease": {"lease_token": "opaque-token", "lease_version": 2, "lease_expires_at": expiry},
        }
    monkeypatch.setattr(server, "_post", fake_post)
    result = server.call_tool("workbuddy_claim_task", {})
    assert result["isError"] is True
    assert server.LEASES == {}


@pytest.mark.parametrize("task_id", [None, 7, "", "   ", "bad\nkey", "x" * 129])
def test_t178_claim_rejects_invalid_task_identity_without_storing_lease(monkeypatch, task_id):
    def fake_post(path, payload):
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        return {
            "claimed": True,
            "task": {"id": task_id, "history": []},
            "lease": {"lease_token": "opaque-token", "lease_version": 2, "lease_expires_at": time.time() + 120},
        }
    monkeypatch.setattr(server, "_post", fake_post)
    result = server.call_tool("workbuddy_claim_task", {})
    assert result["isError"] is True
    assert server.LEASES == {}


@pytest.mark.parametrize("version", [True, False, 0, -1, "2", 2.0, 2 ** 40])
def test_t178_claim_rejects_invalid_lease_versions_without_storing_lease(monkeypatch, version):
    def fake_post(path, payload):
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        return {
            "claimed": True,
            "task": {"id": "task-claim-version", "history": []},
            "lease": {"lease_token": "opaque-token", "lease_version": version, "lease_expires_at": time.time() + 120},
        }
    monkeypatch.setattr(server, "_post", fake_post)
    result = server.call_tool("workbuddy_claim_task", {})
    assert result["isError"] is True
    assert server.LEASES == {}


# T179 — corrupt local lease entries are pruned safely and cannot crash claim.
@pytest.mark.parametrize("record", [None, [], "bad", {}, {"lease_token": "x", "lease_version": True, "lease_expires_at": time.time() + 60}, {"lease_token": "x", "lease_version": 1, "lease_expires_at": float("nan")}])
def test_t179_prune_removes_malformed_local_lease_records(record):
    with server.LEASES_LOCK:
        server.LEASES["corrupt-entry"] = record
    server._prune_expired_leases()
    assert "corrupt-entry" not in server.LEASES


def test_t179_lease_lookup_fails_closed_after_corrupt_entry_is_pruned():
    with server.LEASES_LOCK:
        server.LEASES["corrupt-entry"] = {"lease_token": None, "lease_version": 1, "lease_expires_at": time.time() + 60}
    with pytest.raises(RuntimeError, match="没有该任务的有效租约"):
        server._lease("corrupt-entry")
    assert "corrupt-entry" not in server.LEASES


def test_t179_prune_preserves_valid_unexpired_lease():
    seed("valid-local-lease")
    server._prune_expired_leases()
    assert "valid-local-lease" in server.LEASES


# T180 — heartbeat and cancellation share the strict task identity boundary.
@pytest.mark.parametrize("task_id", ["   ", "bad\nkey", "x" * 129, 7, True])
def test_t180_heartbeat_rejects_invalid_current_task_id_before_network(monkeypatch, task_id):
    calls = []
    monkeypatch.setattr(server, "_post", lambda path, payload: calls.append(path) or {})
    result = server.call_tool("workbuddy_heartbeat", {"status": "busy", "current_task_id": task_id})
    assert result["isError"] is True
    assert calls == []


@pytest.mark.parametrize("task_id", ["   ", "bad" + chr(10) + "key", "bad" + chr(9) + "key", "x" * 129, 7, True])
def test_t180_cancellation_rejects_invalid_task_id_before_network(monkeypatch, task_id):
    # Seed a valid local lease under the malformed key so the downstream
    # missing-lease guard cannot mask removal of the shared task-id validator.
    seed(task_id)
    calls = []
    monkeypatch.setattr(server, "_post", lambda path, payload: calls.append(path) or {})
    result = server.call_tool("workbuddy_check_task_cancellation", {"task_id": task_id})
    assert result["isError"] is True
    assert "task_id" in result["content"][0]["text"]
    assert calls == []


def test_t180_cancellation_trims_valid_task_id_before_network(monkeypatch):
    seed("task-valid")
    calls = []

    def fake_post(path, payload):
        calls.append((path, payload.copy()))
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        return {
            "accepted": True,
            "connector_id": payload["connector_id"],
            "receipt_id": payload["heartbeat_id"],
            "status": "busy",
            "current_task_id": payload["current_task_id"],
            "cancel_requested": False,
        }

    monkeypatch.setattr(server, "_post", fake_post)
    result = server.call_tool("workbuddy_check_task_cancellation", {"task_id": " task-valid "})
    assert result["isError"] is False
    assert calls[-1][1]["current_task_id"] == "task-valid"


def test_t180_heartbeat_trims_valid_task_id_before_network(monkeypatch):
    calls = []
    def fake_post(path, payload):
        calls.append((path, payload.copy()))
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        return {"accepted": True, "connector_id": payload["connector_id"], "receipt_id": payload["heartbeat_id"], "status": "busy", "current_task_id": payload["current_task_id"], "cancel_requested": False}
    monkeypatch.setattr(server, "_post", fake_post)
    result = server.call_tool("workbuddy_heartbeat", {"status": "busy", "current_task_id": " task-valid "})
    assert result["isError"] is False
    assert calls[-1][1]["current_task_id"] == "task-valid"


def test_t180_tool_schemas_publish_claim_and_task_id_bounds():
    claim = next(item for item in server.TOOLS if item["name"] == "workbuddy_claim_task")
    heartbeat = next(item for item in server.TOOLS if item["name"] == "workbuddy_heartbeat")
    assert claim["inputSchema"]["properties"]["agent_ids"]["maxItems"] == 32
    assert claim["inputSchema"]["properties"]["agent_ids"]["uniqueItems"] is True
    assert claim["inputSchema"]["properties"]["lease_seconds"]["minimum"] == 15
    assert heartbeat["inputSchema"]["properties"]["current_task_id"]["maxLength"] == 128

 
# T181 — validate claimed task status before storing the local lease.
@pytest.mark.parametrize("status", [None, [], "submitted", {}, {"state": ""}, {"state": 7}, {"state": "x" * 65}, {"state": "bad" + chr(0) + "state"}])
def test_t181_claim_rejects_malformed_task_status_without_storing_lease(monkeypatch, status):
    def fake_post(path, payload):
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        return {
            "claimed": True,
            "task": {"id": "task-status", "agentId": "echo", "status": status, "history": []},
            "lease": {"lease_token": "opaque-token", "lease_version": 2, "lease_expires_at": time.time() + 120},
        }
    monkeypatch.setattr(server, "_post", fake_post)
    result = server.call_tool("workbuddy_claim_task", {})
    assert result["isError"] is True
    assert server.LEASES == {}


# T182 — validate the claimed agent identity before exposing it to the model.
@pytest.mark.parametrize("agent_id", [None, 7, "", "bad id", "../escape", "x" * 65, "bad" + chr(10) + "id"])
def test_t182_claim_rejects_malformed_agent_identity_without_storing_lease(monkeypatch, agent_id):
    def fake_post(path, payload):
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        return {
            "claimed": True,
            "task": {"id": "task-agent", "agentId": agent_id, "status": {"state": "submitted"}, "history": []},
            "lease": {"lease_token": "opaque-token", "lease_version": 2, "lease_expires_at": time.time() + 120},
        }
    monkeypatch.setattr(server, "_post", fake_post)
    result = server.call_tool("workbuddy_claim_task", {})
    assert result["isError"] is True
    assert server.LEASES == {}


# T183 — bound claim history and aggregate prompt text before lease registration.
@pytest.mark.parametrize(
    "history",
    [
        [{"parts": []}] * 101,
        [{"parts": [{}] * 257}],
        [{"parts": [{"kind": "text", "text": "x" * 20001}]}],
        [{"parts": [{"kind": "text", "text": 123}]}],
    ],
)
def test_t183_claim_rejects_oversized_or_malformed_history_without_storing_lease(monkeypatch, history):
    def fake_post(path, payload):
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        return {
            "claimed": True,
            "task": {"id": "task-history", "agentId": "echo", "status": {"state": "submitted"}, "history": history},
            "lease": {"lease_token": "opaque-token", "lease_version": 2, "lease_expires_at": time.time() + 120},
        }
    monkeypatch.setattr(server, "_post", fake_post)
    result = server.call_tool("workbuddy_claim_task", {})
    assert result["isError"] is True
    assert server.LEASES == {}


# T184 — bound untrusted cancellation reasons in heartbeat receipts.
@pytest.mark.parametrize("reason", ["x" * 1001, "bad" + chr(0) + "reason", 7, []])
def test_t184_heartbeat_rejects_malformed_cancel_reason(monkeypatch, reason):
    calls = []
    def fake_post(path, payload):
        calls.append(path)
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        return {
            "accepted": True,
            "connector_id": payload["connector_id"],
            "receipt_id": payload["heartbeat_id"],
            "status": payload["status"],
            "current_task_id": payload.get("current_task_id"),
            "cancel_requested": False,
            "cancel_reason": reason,
        }
    monkeypatch.setattr(server, "_post", fake_post)
    result = server.call_tool("workbuddy_heartbeat", {"status": "idle"})
    assert result["isError"] is True
    assert calls == ["handshake", "heartbeat"]


def test_t184_heartbeat_accepts_bounded_cancel_reason(monkeypatch):
    def fake_post(path, payload):
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        return {
            "accepted": True,
            "connector_id": payload["connector_id"],
            "receipt_id": payload["heartbeat_id"],
            "status": payload["status"],
            "current_task_id": payload.get("current_task_id"),
            "cancel_requested": True,
            "cancel_reason": "operator requested stop",
        }
    monkeypatch.setattr(server, "_post", fake_post)
    result = server.call_tool("workbuddy_heartbeat", {"status": "idle"})
    assert result["isError"] is False
    assert "operator requested stop" in result["content"][0]["text"]

# T185–T188 — constrain and stabilize idempotent lifecycle replay.

@pytest.mark.parametrize("path", [
    "claim", "tasks/task-1/start", "tasks/task-1/renew",
    "tasks/task-1/cancel", "heartbeat", "../tasks/task-1/progress",
])
def test_t185_non_idempotent_or_unknown_routes_are_rejected_before_network(monkeypatch, path):
    seed()
    calls = []
    monkeypatch.setattr(server, "_post", lambda p, payload: calls.append((p, payload)) or {})
    payload = {**server._lease("task-validation"), "sequence": 1, "message": "checkpoint"}
    with pytest.raises(RuntimeError, match="仅允许重试"):
        server._post_idempotent(path, payload)
    assert calls == []


@pytest.mark.parametrize("payload", [
    {"lease_token": "private-lease-material", "lease_version": 3, "message": "x"},
    {"lease_token": "private-lease-material", "lease_version": 3, "sequence": True, "message": "x"},
    {"lease_token": "private-lease-material", "lease_version": 3, "sequence": 1, "message": ""},
    {"lease_token": "private-lease-material", "lease_version": 3, "sequence": 1, "message": "x" * 4001},
    {"lease_token": "", "lease_version": 3, "sequence": 1, "message": "x"},
    {"lease_token": "private-lease-material", "lease_version": True, "sequence": 1, "message": "x"},
])
def test_t186_progress_retry_requires_complete_bounded_lease_and_payload(monkeypatch, payload):
    calls = []
    monkeypatch.setattr(server, "_post", lambda path, data: calls.append((path, data)) or {})
    with pytest.raises(RuntimeError):
        server._post_idempotent("tasks/task-validation/progress", payload)
    assert calls == []


@pytest.mark.parametrize("payload", [
    {"lease_token": "private-lease-material", "lease_version": 3, "state": "completed", "output": "ok"},
    {"lease_token": "private-lease-material", "lease_version": 3, "result_key": "short", "state": "completed", "output": "ok"},
    {"lease_token": "private-lease-material", "lease_version": 3, "result_key": "stable-key-1", "state": "running", "output": "ok"},
    {"lease_token": "private-lease-material", "lease_version": 3, "result_key": "stable-key-1", "state": "failed", "output": "x" * 20001},
])
def test_t187_result_retry_requires_stable_bounded_idempotency_key(monkeypatch, payload):
    calls = []
    monkeypatch.setattr(server, "_post", lambda path, data: calls.append((path, data)) or {})
    with pytest.raises(RuntimeError):
        server._post_idempotent("tasks/task-validation/result", payload)
    assert calls == []


def test_t188_retry_attempts_receive_immutable_payload_snapshot(monkeypatch):
    seed()
    original = {**server._lease("task-validation"), "sequence": 4, "message": "checkpoint-4"}
    seen = []
    sleeps = []
    def fake_post(path, payload):
        seen.append(payload.copy())
        if len(seen) == 1:
            payload["message"] = "mutated-by-transport"
            raise RuntimeError("Hub HTTP 503: temporary")
        return {"accepted": True}
    monkeypatch.setattr(server, "_post", fake_post)
    monkeypatch.setattr(server.time, "sleep", lambda delay: sleeps.append(delay))
    result = server._post_idempotent("tasks/task-validation/progress", original)
    assert result == {"accepted": True}
    assert [item["message"] for item in seen] == ["checkpoint-4", "checkpoint-4"]
    assert sleeps == [0.2]
    assert original["message"] == "checkpoint-4"


def test_t188_retry_stops_after_three_transient_attempts(monkeypatch):
    seed()
    calls = []
    sleeps = []
    def fake_post(path, payload):
        calls.append(payload.copy())
        raise RuntimeError("Hub HTTP 503: temporary")
    monkeypatch.setattr(server, "_post", fake_post)
    monkeypatch.setattr(server.time, "sleep", lambda delay: sleeps.append(delay))
    with pytest.raises(RuntimeError, match="Hub HTTP 503"):
        server._post_idempotent(
            "tasks/task-validation/progress",
            {**server._lease("task-validation"), "sequence": 1, "message": "x"},
        )
    assert len(calls) == 3
    assert sleeps == [0.2, 0.4]


# T189–T192 — canonical route and exact replay payload contracts.

@pytest.mark.parametrize("path", [
    "tasks/%74ask-validation/progress",
    "tasks/task%2Fvalidation/progress",
    "tasks/../progress",
    "tasks/%2e%2e/progress",
    "tasks/%20task-validation/progress",
    "tasks/task-validation/progress?debug=1",
    "tasks/task-validation/result#fragment",
])
def test_t189_noncanonical_or_ambiguous_retry_paths_fail_before_network(monkeypatch, path):
    calls = []
    monkeypatch.setattr(server, "_post", lambda p, payload: calls.append((p, payload)) or {})
    payload = {"lease_token": "private-lease-material", "lease_version": 3,
               "sequence": 1, "message": "checkpoint"}
    with pytest.raises(RuntimeError):
        server._post_idempotent(path, payload)
    assert calls == []


@pytest.mark.parametrize("payload", [
    {"lease_token": "private-lease-material", "lease_version": 3,
     "sequence": 1, "message": "checkpoint", "unexpected": "field"},
    {"lease_token": "private-lease-material", "lease_version": 3,
     "sequence": 1},
    {"lease_token": "private-lease-material", "lease_version": 3,
     "result_key": "stable-key-1", "state": "completed", "output": "done",
     "extra": None},
])
def test_t190_retry_payload_rejects_unknown_or_missing_fields_before_network(monkeypatch, payload):
    calls = []
    monkeypatch.setattr(server, "_post", lambda p, data: calls.append((p, data)) or {})
    path = ("tasks/task-validation/result" if "result_key" in payload
            else "tasks/task-validation/progress")
    with pytest.raises(RuntimeError, match="payload 字段集合"):
        server._post_idempotent(path, payload)
    assert calls == []


@pytest.mark.parametrize("state", [None, [], {}, 1, True])
def test_t191_result_state_wrong_types_fail_closed_without_network(monkeypatch, state):
    calls = []
    monkeypatch.setattr(server, "_post", lambda p, data: calls.append((p, data)) or {})
    payload = {"lease_token": "private-lease-material", "lease_version": 3,
               "result_key": "stable-key-1", "state": state, "output": "done"}
    with pytest.raises(RuntimeError, match="state 无效"):
        server._post_idempotent("tasks/task-validation/result", payload)
    assert calls == []


def test_t192_each_retry_gets_a_distinct_payload_object_and_preserves_identity(monkeypatch):
    seed()
    original = {**server._lease("task-validation"), "sequence": 9, "message": "stable-message"}
    seen_payloads = []
    seen_values = []
    sleeps = []
    def fake_post(path, payload):
        seen_payloads.append(payload)
        seen_values.append((payload["lease_token"], payload["message"]))
        if len(seen_payloads) == 1:
            payload["lease_token"] = "transport-mutated-secret"
            payload["message"] = "transport-mutated-message"
            raise RuntimeError("Hub HTTP 502: temporary")
        return {"accepted": True}
    monkeypatch.setattr(server, "_post", fake_post)
    monkeypatch.setattr(server.time, "sleep", lambda delay: sleeps.append(delay))
    assert server._post_idempotent("tasks/task-validation/progress", original) == {"accepted": True}
    assert len(seen_payloads) == 2 and seen_payloads[0] is not seen_payloads[1]
    assert seen_values == [
        ("private-lease-material", "stable-message"),
        ("private-lease-material", "stable-message"),
    ]
    assert original["lease_token"] == "private-lease-material"
    assert sleeps == [0.2]


@pytest.mark.parametrize("state", [None, [], {}, 1, True])
def test_t191_submit_result_entrypoint_rejects_wrong_state_types_without_typeerror_or_network(monkeypatch, state):
    seed()
    calls = []
    monkeypatch.setattr(server, "_post", lambda path, payload: calls.append((path, payload)) or {})

    result = server.call_tool(
        "workbuddy_submit_result",
        {"task_id": "task-validation", "state": state, "output": "done"},
    )

    assert result["isError"] is True
    message = result["content"][0]["text"]
    assert "state 必须是 completed 或 failed" in message
    assert "TypeError" not in message
    assert "unhashable" not in message
    assert calls == []
    assert "task-validation" in server.LEASES


# T193 — start receipts must identify the requested task and carry a bounded status.
@pytest.mark.parametrize(
    "receipt",
    [
        None,
        [],
        {},
        {"id": "other-task", "status": {"state": "running"}},
        {"id": "task-validation", "status": None},
        {"id": "task-validation", "status": {"state": []}},
        {"id": "task-validation", "status": {"state": ""}},
        {"id": "task-validation", "status": {"state": "a" * 65}},
        {"id": "task-validation", "status": {"state": "bad" + chr(10) + "state"}},
    ],
)
def test_t193_start_rejects_malformed_or_mismatched_task_receipts(monkeypatch, receipt):
    seed()
    calls = []
    monkeypatch.setattr(
        server, "_post",
        lambda path, payload: calls.append((path, payload)) or receipt,
    )

    result = server.call_tool("workbuddy_start_task", {"task_id": "task-validation"})

    assert result["isError"] is True
    assert len(calls) == 1
    assert "task-validation" in server.LEASES


def test_t193_start_accepts_matching_task_receipt(monkeypatch):
    seed()
    task = {"id": "task-validation", "status": {"state": "running"}}
    monkeypatch.setattr(server, "_post", lambda path, payload: task)

    result = server.call_tool("workbuddy_start_task", {"task_id": "task-validation"})

    assert result["isError"] is False
    assert "task-validation" in server.LEASES


# T194 — progress acknowledgements require a matching task and boolean replay flag.
@pytest.mark.parametrize(
    "receipt",
    [
        None,
        [],
        {},
        {"task": {"id": "other-task", "status": {"state": "working"}}, "idempotent_replay": False},
        {"task": {"id": "task-validation", "status": None}, "idempotent_replay": False},
        {"task": {"id": "task-validation", "status": {"state": "working"}}, "idempotent_replay": 1},
        {"task": {"id": "task-validation", "status": {"state": "working"}}, "idempotent_replay": False, "extra": True},
    ],
)
def test_t194_progress_rejects_malformed_acknowledgements(monkeypatch, receipt):
    seed()
    monkeypatch.setattr(server, "_post", lambda path, payload: receipt)

    result = server.call_tool(
        "workbuddy_progress_task",
        {"task_id": "task-validation", "sequence": 1, "message": "checkpoint"},
    )

    assert result["isError"] is True
    assert "task-validation" in server.LEASES


def test_t194_progress_accepts_matching_acknowledgement(monkeypatch):
    seed()
    receipt = {
        "task": {"id": "task-validation", "status": {"state": "working"}},
        "idempotent_replay": False,
    }
    monkeypatch.setattr(server, "_post", lambda path, payload: receipt)

    result = server.call_tool(
        "workbuddy_progress_task",
        {"task_id": "task-validation", "sequence": 1, "message": "checkpoint"},
    )

    assert result["isError"] is False
    assert "task-validation" in server.LEASES


# T195 — result acknowledgement must confirm the requested terminal state before lease cleanup.
@pytest.mark.parametrize(
    "receipt",
    [
        None,
        [],
        {},
        {"task": {"id": "other-task", "status": {"state": "completed"}}, "idempotent_replay": False},
        {"task": {"id": "task-validation", "status": {"state": "failed"}}, "idempotent_replay": False},
        {"task": {"id": "task-validation", "status": {"state": "completed"}}, "idempotent_replay": "false"},
        {"task": {"id": "task-validation", "status": {"state": "completed"}}, "idempotent_replay": False, "extra": True},
    ],
)
def test_t195_result_rejects_untrusted_receipts_and_preserves_lease(monkeypatch, receipt):
    seed()
    monkeypatch.setattr(server, "_post", lambda path, payload: receipt)

    result = server.call_tool(
        "workbuddy_submit_result",
        {"task_id": "task-validation", "state": "completed", "output": "done"},
    )

    assert result["isError"] is True
    assert "task-validation" in server.LEASES


def test_t195_result_cleans_lease_only_after_matching_terminal_receipt(monkeypatch):
    seed()
    receipt = {
        "task": {"id": "task-validation", "status": {"state": "completed"}},
        "idempotent_replay": False,
    }
    monkeypatch.setattr(server, "_post", lambda path, payload: receipt)

    result = server.call_tool(
        "workbuddy_submit_result",
        {"task_id": "task-validation", "state": "completed", "output": "done"},
    )

    assert result["isError"] is False
    assert "task-validation" not in server.LEASES


# T196 — renew accepts only the documented expiry receipt and never mutates on shape errors.
@pytest.mark.parametrize(
    "receipt",
    [
        None,
        [],
        {},
        {"lease_expires_at": time.time() + 120, "lease_token": "unexpected"},
        {"lease_expires_at": time.time() + 120, "extra": None},
    ],
)
def test_t196_renew_rejects_malformed_or_extended_receipts_without_mutating_lease(monkeypatch, receipt):
    seed()
    old_expiry = server.LEASES["task-validation"]["lease_expires_at"]
    monkeypatch.setattr(server, "_post", lambda path, payload: receipt)

    result = server.call_tool("workbuddy_renew_task", {"task_id": "task-validation"})

    assert result["isError"] is True
    assert server.LEASES["task-validation"]["lease_expires_at"] == old_expiry


def test_t196_renew_accepts_exact_future_expiry_receipt(monkeypatch):
    seed()
    expiry = time.time() + 180
    monkeypatch.setattr(
        server, "_post",
        lambda path, payload: {"lease_expires_at": expiry},
    )

    result = server.call_tool("workbuddy_renew_task", {"task_id": "task-validation"})

    assert result["isError"] is False
    assert server.LEASES["task-validation"]["lease_expires_at"] == expiry
