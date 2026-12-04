from __future__ import annotations
import json, os, subprocess, sys, time
from pathlib import Path
import pytest
import workbuddy_mcp_server as server
ROOT=Path(__file__).resolve().parents[1]
@pytest.fixture(autouse=True)
def reset_state(monkeypatch):
 with server.LEASES_LOCK: server.LEASES.clear()
 server.LEASES_CONFIG_KEY=None
 server.HANDSHAKE_READY=False
 server.HANDSHAKE_CACHE_KEY=None
 server.LAST_RECOVERY_SNAPSHOT=None
 with server.STDIO_DIAGNOSTICS_LOCK:
  server.STDIO_DIAGNOSTICS.update({
   "total_lines": 0, "blank_lines": 0, "unterminated_lines": 0,
   "parse_errors": 0, "oversized_lines": 0,
   "decode_replacements": 0, "consecutive_parse_errors": 0,
   "max_consecutive_parse_errors": 0,
   "invalid_requests": 0, "notifications": 0, "unknown_methods": 0, "tool_errors": 0, "input_errors": 0,
  })
 monkeypatch.setenv("A2A_WORKBUDDY_CONNECTOR_ID","workbuddy-personal")
 monkeypatch.setenv("A2A_WORKBUDDY_HUB_URL","https://hub.example.test")
 monkeypatch.setenv("A2A_WORKBUDDY_CONNECTOR_TOKEN","x"*48)
 yield
 with server.LEASES_LOCK: server.LEASES.clear()
def test_config_requires_https_and_long_token(monkeypatch):
 monkeypatch.setenv("A2A_WORKBUDDY_HUB_URL","http://example.test")
 with pytest.raises(RuntimeError,match="HTTPS"): server._config()
 monkeypatch.setenv("A2A_WORKBUDDY_HUB_URL","http://127.0.0.1:8080")
 assert server._config()[0]=="http://127.0.0.1:8080"
 monkeypatch.setenv("A2A_WORKBUDDY_CONNECTOR_TOKEN","short")
 with pytest.raises(RuntimeError,match="32"): server._config()
def test_claim_keeps_lease_secret_out_of_model_result(monkeypatch):
 task={"id":"task-1","agentId":"codex","status":{"state":"submitted"},"history":[{"parts":[{"kind":"text","text":"请审查代码"}]}]}
 monkeypatch.setattr(server,"_post",lambda path,payload: ({"accepted":True,"connector_id":"workbuddy-personal"} if path=="handshake" else {"claimed":True,"task":task,"lease":{"lease_token":"SECRET-LEASE-MATERIAL","lease_version":2,"lease_expires_at":time.time()+120}}))
 result=server.tool_claim({}); text=result["content"][0]["text"]
 assert "请审查代码" in text and "task-1" in text
 assert "SECRET-LEASE-MATERIAL" not in text
 assert server.LEASES["task-1"]["lease_version"]==2
def test_lifecycle_uses_private_lease_and_stable_result_key(monkeypatch):
 calls=[]
 task={"id":"task-2","status":{"state":"running"}}
 def fake_post(path,payload):
  calls.append((path,payload))
  if path.endswith("/renew"): return {"lease_expires_at":time.time()+120}
  if path.endswith("/progress"): return {"task":task,"idempotent_replay":False}
  if path.endswith("/result"): return {"task":{**task,"status":{"state":"completed"}},"idempotent_replay":False}
  return task
 monkeypatch.setattr(server,"_post",fake_post)
 with server.LEASES_LOCK: server.LEASES["task-2"]={"lease_token":"private-lease","lease_version":3,"lease_expires_at":time.time()+120}
 assert not server.tool_start({"task_id":"task-2"})["isError"]
 assert not server.tool_renew({"task_id":"task-2"})["isError"]
 assert not server.tool_progress({"task_id":"task-2","sequence":1,"message":"开始检查"})["isError"]
 assert not server.tool_result({"task_id":"task-2","state":"completed","output":"PASS"})["isError"]
 assert [c[0] for c in calls]==["tasks/task-2/start","tasks/task-2/renew","tasks/task-2/progress","tasks/task-2/result"]
 assert calls[-1][1]["result_key"]=="task-2:workbuddy-result-v1"
 assert calls[-1][1]["lease_token"]=="private-lease"
 assert "task-2" not in server.LEASES
def test_task_lifecycle_rejects_unknown_lease():
 # Exercise the same wrapper used by the MCP tools/call protocol handler.
 # Tool functions intentionally raise; call_tool converts exceptions into MCP error envelopes.
 result=server.call_tool("workbuddy_start_task",{"task_id":"not-claimed"})
 assert result["isError"] is True and "没有该任务" in result["content"][0]["text"]
def test_no_task_is_a_normal_result(monkeypatch):
 monkeypatch.setattr(server,"_post",lambda path,payload: ({"accepted":True,"connector_id":"workbuddy-personal"} if path=="handshake" else {"claimed":False}))
 result=server.tool_claim({})
 assert result["isError"] is False and "没有可领取" in result["content"][0]["text"]
def test_stdio_handshake_and_tools_list():
 payload="\n".join([json.dumps({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05"}}),json.dumps({"jsonrpc":"2.0","method":"notifications/initialized"}),json.dumps({"jsonrpc":"2.0","id":2,"method":"tools/list"}),""])
 proc=subprocess.run([sys.executable,str(ROOT/"workbuddy_mcp_server.py")],input=payload,capture_output=True,text=True,encoding="utf-8",timeout=10,cwd=str(ROOT),env=os.environ.copy())
 assert proc.returncode==0
 replies=[json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
 assert [item["id"] for item in replies]==[1,2]
 tools=replies[1]["result"]["tools"]
 assert {item["name"] for item in tools}==set(server.TOOL_FUNCS)
 assert "SECRET" not in proc.stdout


def test_claim_refuses_second_active_task_until_result_is_submitted(monkeypatch):
 calls=[]
 task={"id":"task-active","agentId":"codex","status":{"state":"submitted"},"history":[{"parts":[{"kind":"text","text":"do work"}]}]}
 monkeypatch.setattr(server,"_post",lambda path,payload:calls.append(path) or ({"accepted":True,"connector_id":"workbuddy-personal"} if path=="handshake" else {
  "claimed":True,"task":task,"lease":{"lease_token":"private-lease-material","lease_version":1,"lease_expires_at":time.time()+120}
 }))
 first=server.tool_claim({})
 second=server.tool_claim({})
 assert first["isError"] is False
 assert second["isError"] is True
 assert calls==["handshake","claim"]
 assert "已有未完成任务" in second["content"][0]["text"]


def test_expired_local_lease_is_pruned_before_next_claim(monkeypatch):
 task={"id":"task-next","agentId":"codex","status":{"state":"submitted"},"history":[{"parts":[{"kind":"text","text":"next"}]}]}
 with server.LEASES_LOCK:
  server.LEASES["task-expired"]={"lease_token":"old-secret","lease_version":1,"lease_expires_at":time.time()-1}
 monkeypatch.setattr(server,"_post",lambda path,payload: ({"accepted":True,"connector_id":"workbuddy-personal"} if path=="handshake" else {
  "claimed":True,"task":task,"lease":{"lease_token":"new-secret-material","lease_version":1,"lease_expires_at":time.time()+120}
 }))
 result=server.tool_claim({})
 assert result["isError"] is False
 assert "task-expired" not in server.LEASES
 assert "task-next" in server.LEASES


def test_renew_updates_local_lease_expiry(monkeypatch):
 with server.LEASES_LOCK:
  server.LEASES["task-renew"]={"lease_token":"private-lease","lease_version":2,"lease_expires_at":time.time()+30}
 expected=time.time()+300
 monkeypatch.setattr(server,"_post",lambda path,payload:{"lease_expires_at":expected})
 result=server.tool_renew({"task_id":"task-renew"})
 assert result["isError"] is False
 assert server.LEASES["task-renew"]["lease_expires_at"]==expected


def test_progress_and_result_retry_transient_failures_with_stable_idempotency(monkeypatch):
 calls=[]
 with server.LEASES_LOCK:
  server.LEASES["task-retry"]={"lease_token":"private-lease","lease_version":4,"lease_expires_at":time.time()+120}
 def flaky_post(path,payload):
  calls.append((path,payload.copy()))
  if path.endswith("/progress") and sum(p.endswith("/progress") for p,_ in calls)==1:
   raise RuntimeError("Hub HTTP 503: temporary")
  if path.endswith("/result") and sum(p.endswith("/result") for p,_ in calls)==1:
   raise RuntimeError("无法连接 Hub：TimeoutError")
  if path.endswith("/progress"):
   return {"task":{"id":"task-retry","status":{"state":"working"}},"idempotent_replay":False}
  return {"task":{"id":"task-retry","status":{"state":"completed"}},"idempotent_replay":False}
 monkeypatch.setattr(server,"_post",flaky_post)
 monkeypatch.setattr(server.time,"sleep",lambda _seconds:None)
 progress=server.tool_progress({"task_id":"task-retry","sequence":7,"message":"same update"})
 result=server.tool_result({"task_id":"task-retry","state":"completed","output":"done"})
 assert progress["isError"] is False and result["isError"] is False
 progress_calls=[payload for path,payload in calls if path.endswith("/progress")]
 result_calls=[payload for path,payload in calls if path.endswith("/result")]
 assert len(progress_calls)==2 and progress_calls[0]==progress_calls[1]
 assert len(result_calls)==2 and result_calls[0]==result_calls[1]
 assert result_calls[0]["result_key"]=="task-retry:workbuddy-result-v1"
 assert "task-retry" not in server.LEASES


def test_idempotent_retry_does_not_retry_conflicts_or_claim(monkeypatch):
 attempts=[]
 def conflict(_path,_payload):
  attempts.append("called")
  raise RuntimeError("Hub HTTP 409: lease conflict")
 monkeypatch.setattr(server,"_post",conflict)
 with pytest.raises(RuntimeError,match="409"):
  server._post_idempotent("tasks/task-1/progress",{"lease_token":"test-lease-token","lease_version":1,"sequence":1,"message":"x"})
 assert len(attempts)==1

 claim_attempts=[]
 def fail_claim_after_handshake(path,payload):
  claim_attempts.append(path)
  if path=="handshake":
   return {"accepted":True,"connector_id":"workbuddy-personal"}
  raise RuntimeError("Hub HTTP 503: unavailable")
 monkeypatch.setattr(server,"_post",fail_claim_after_handshake)
 result=server.call_tool("workbuddy_claim_task",{})
 assert result["isError"] is True
 assert claim_attempts==["handshake","claim"]



@pytest.mark.parametrize("status", [500, 502, 503, 504])
def test_idempotent_retry_accepts_only_transient_server_statuses(monkeypatch, status):
 attempts = []
 def flaky_post(path, payload):
  attempts.append((path, payload.copy()))
  if len(attempts) == 1:
   raise RuntimeError(f"Hub HTTP {status}: temporary")
  return {"ok": True}
 monkeypatch.setattr(server, "_post", flaky_post)
 monkeypatch.setattr(server.time, "sleep", lambda _seconds: None)
 payload = {"lease_token": "test-lease-token", "lease_version": 1, "sequence": 3, "message": "stable"}
 assert server._post_idempotent("tasks/task-1/progress", payload) == {"ok": True}
 assert len(attempts) == 2
 assert attempts[0] == attempts[1] == ("tasks/task-1/progress", payload)


def test_idempotent_retry_stops_after_three_total_attempts(monkeypatch):
 attempts = []
 def unavailable(path, payload):
  attempts.append((path, payload.copy()))
  raise RuntimeError("Hub HTTP 503: still unavailable")
 monkeypatch.setattr(server, "_post", unavailable)
 monkeypatch.setattr(server.time, "sleep", lambda _seconds: None)
 payload = {"lease_token": "test-lease-token", "lease_version": 1, "result_key": "task-1:stable-result", "state": "completed", "output": "done"}
 with pytest.raises(RuntimeError, match="503"):
  server._post_idempotent("tasks/task-1/result", payload)
 assert len(attempts) == 3
 assert attempts[0] == attempts[1] == attempts[2]


def test_claim_performs_handshake_once_before_claim(monkeypatch):
    calls = []
    task = {"id": "task-hs", "agentId": "codex", "status": {"state": "submitted"}, "history": []}

    def fake_post(path, payload):
        calls.append((path, payload))
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        return {"claimed": True, "task": task, "lease": {
            "lease_token": "private-lease-material", "lease_version": 1,
            "lease_expires_at": time.time() + 120,
        }}

    monkeypatch.setattr(server, "_post", fake_post)
    assert server.tool_claim({})["isError"] is False
    assert [path for path, _ in calls] == ["handshake", "claim"]
    assert calls[0][1]["protocol_version"] == "1.0"
    assert "claim" in calls[0][1]["capabilities"]
    assert server.HANDSHAKE_READY is True


def test_handshake_identity_mismatch_fails_closed(monkeypatch):
    monkeypatch.setattr(server, "_post", lambda _path, _payload: {
        "accepted": True, "connector_id": "attacker-connector",
    })
    result = server.call_tool("workbuddy_claim_task", {})
    assert result["isError"] is True
    assert "identity" in result["content"][0]["text"]


def test_connector_id_rejects_invalid_values(monkeypatch):
    monkeypatch.setenv("A2A_WORKBUDDY_CONNECTOR_ID", "../other")
    with pytest.raises(RuntimeError, match="格式无效"):
        server._connector_id()


def test_heartbeat_requires_handshake_and_sends_configured_identity(monkeypatch):
    calls = []
    monkeypatch.setattr(server, "_post", lambda path, payload: calls.append((path, payload)) or (
        {"accepted": True, "connector_id": "workbuddy-personal"} if path == "handshake"
        else {
            "accepted": True, "connector_id": payload["connector_id"],
            "receipt_id": payload["heartbeat_id"], "status": payload["status"],
            "current_task_id": payload["current_task_id"],
            "cancel_requested": False, "cancel_reason": None,
        }
    ))
    result = server.tool_heartbeat({"status": "busy", "current_task_id": "task-123"})
    assert result["isError"] is False
    assert [path for path, _ in calls] == ["handshake", "heartbeat"]
    assert calls[1][1]["connector_id"] == "workbuddy-personal"
    assert calls[1][1]["status"] == "busy"
    assert calls[1][1]["current_task_id"] == "task-123"
    assert "lease_token" not in result["content"][0]["text"]


def test_status_uses_authenticated_get_after_handshake(monkeypatch):
    calls = []
    monkeypatch.setattr(server, "_post", lambda path, payload: calls.append(("POST", path)) or {
        "accepted": True, "connector_id": "workbuddy-personal",
    })
    monkeypatch.setattr(server, "_get", lambda path: calls.append(("GET", path)) or {
        "connector_id": "workbuddy-personal", "online": True, "status": "idle",
    })
    result = server.tool_status({})
    assert result["isError"] is False
    assert calls == [("POST", "handshake"), ("GET", "presence")]
    assert "online" in result["content"][0]["text"]


def test_heartbeat_rejects_invalid_status_before_network(monkeypatch):
    calls = []
    monkeypatch.setattr(server, "_post", lambda path, payload: calls.append(path) or {
        "accepted": True, "connector_id": "workbuddy-personal",
    })
    result = server.call_tool("workbuddy_heartbeat", {"status": "root"})
    assert result["isError"] is True
    assert calls == []


def test_connection_check_is_task_free_and_returns_redacted_receipts(monkeypatch):
    calls = []
    def fake_post(path, payload):
        calls.append(("POST", path, payload.copy()))
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        if path == "heartbeat":
            return {
                "accepted": True, "connector_id": payload["connector_id"],
                "receipt_id": payload["heartbeat_id"], "status": payload["status"],
                "current_task_id": payload["current_task_id"],
                "cancel_requested": False, "cancel_reason": None,
                "server_time": "2026-11-23T10:00:00Z",
            }
        raise AssertionError(f"unexpected POST {path}")
    def fake_get(path):
        calls.append(("GET", path, {}))
        return {"connector_id": "workbuddy-personal", "online": True, "server_time": "2026-11-23T10:00:00Z"}
    monkeypatch.setattr(server, "_post", fake_post)
    monkeypatch.setattr(server, "_get", fake_get)
    result = server.call_tool("workbuddy_connection_check", {})
    assert result["isError"] is False
    payload = json.loads(result["content"][0]["text"])
    assert payload["connection_check"] == "passed"
    assert payload["handshake_accepted"] is True
    assert payload["heartbeat_accepted"] is True
    assert payload["presence_online_after"] is True
    assert payload["task_claimed"] is False
    assert payload["task_executed"] is False
    assert [call[1] for call in calls] == ["handshake", "presence", "heartbeat", "presence"]
    assert calls[2][2]["status"] == "idle"
    assert calls[2][2]["current_task_id"] is None
    assert all("claim" not in call[1] for call in calls)
    assert "lease_token" not in result["content"][0]["text"]


def test_connection_check_fails_closed_when_heartbeat_not_accepted(monkeypatch):
    calls = []
    monkeypatch.setattr(server, "_post", lambda path, payload: (
        {"accepted": True, "connector_id": "workbuddy-personal"}
        if path == "handshake" else {"accepted": False}
    ))
    monkeypatch.setattr(server, "_get", lambda _path: {"connector_id": "workbuddy-personal", "online": True})
    result = server.call_tool("workbuddy_connection_check", {})
    assert result["isError"] is True
    assert "Hub 未确认连接检查心跳" in result["content"][0]["text"]


def test_connection_check_trace_has_ordered_timestamps_and_never_fabricates_receipt_ids(monkeypatch):
    calls = []
    def fake_post(path, payload):
        calls.append(("POST", path, payload.copy()))
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        if path == "heartbeat":
            return {
                "accepted": True, "connector_id": payload["connector_id"],
                "status": payload["status"], "current_task_id": payload["current_task_id"],
                "cancel_requested": False, "cancel_reason": None,
                "server_time": "2026-11-23T10:00:00Z",
            }
        raise AssertionError(f"unexpected POST {path}")
    def fake_get(path):
        calls.append(("GET", path, {}))
        return {"connector_id": "workbuddy-personal", "online": True}
    monkeypatch.setattr(server, "_post", fake_post)
    monkeypatch.setattr(server, "_get", fake_get)
    result = server.call_tool("workbuddy_connection_check", {})
    assert result["isError"] is False
    payload = json.loads(result["content"][0]["text"])
    assert payload["check_id"].startswith("conn-")
    assert payload["heartbeat_id"].startswith("hb-")
    assert payload["handshake_receipt_id"] is None
    assert payload["heartbeat_receipt_id"] is None
    timestamps = [
        payload["started_at"],
        payload["handshake_observed_at"],
        payload["presence_before_observed_at"],
        payload["heartbeat_observed_at"],
        payload["presence_after_observed_at"],
        payload["completed_at"],
    ]
    from datetime import datetime
    parsed = [datetime.fromisoformat(value.replace("Z", "+00:00")) for value in timestamps]
    assert parsed == sorted(parsed)
    assert payload["task_claimed"] is False and payload["task_executed"] is False
    assert [call[1] for call in calls] == ["handshake", "presence", "heartbeat", "presence"]


@pytest.mark.parametrize(
    ("presence", "message"),
    [
        ({"connector_id": "workbuddy-personal", "online": False}, "未确认 online"),
        ({"connector_id": "other-connector", "online": True}, "identity"),
    ],
)
def test_connection_check_fails_closed_when_final_presence_is_not_our_online_connector(
    monkeypatch, presence, message
):
    post_calls = []

    def fake_post(path, payload):
        post_calls.append(path)
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        if path == "heartbeat":
            return {
                "accepted": True, "connector_id": payload["connector_id"],
                "receipt_id": payload["heartbeat_id"], "status": payload["status"],
                "current_task_id": payload["current_task_id"],
                "cancel_requested": False, "cancel_reason": None,
            }
        raise AssertionError(f"unexpected POST {path}")

    get_calls = []

    def fake_get(path):
        get_calls.append(path)
        return {"connector_id": "workbuddy-personal", "online": True} if len(get_calls) == 1 else presence

    monkeypatch.setattr(server, "_post", fake_post)
    monkeypatch.setattr(server, "_get", fake_get)
    result = server.call_tool("workbuddy_connection_check", {})

    assert result["isError"] is True
    assert message in result["content"][0]["text"]
    assert post_calls == ["handshake", "heartbeat"]
    assert get_calls == ["presence", "presence"]


def test_cancellation_checkpoint_keeps_lease_when_hub_reports_not_cancelled(monkeypatch):
    calls = []
    with server.LEASES_LOCK:
        server.LEASES["task-check"] = {
            "lease_token": "private-lease", "lease_version": 7,
            "lease_expires_at": time.time() + 120,
        }

    def fake_post(path, payload):
        calls.append((path, payload.copy()))
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        return {
            "accepted": True, "connector_id": "workbuddy-personal",
            "receipt_id": payload["heartbeat_id"], "status": "busy",
            "current_task_id": "task-check", "cancel_requested": False,
            "cancel_reason": None,
        }

    monkeypatch.setattr(server, "_post", fake_post)
    result = server.call_tool("workbuddy_check_task_cancellation", {"task_id": "task-check"})
    assert result["isError"] is False
    payload = json.loads(result["content"][0]["text"])
    assert payload["cancel_requested"] is False
    assert payload["should_stop"] is False
    assert payload["local_lease_discarded"] is False
    assert "task-check" in server.LEASES
    assert [path for path, _ in calls] == ["handshake", "heartbeat"]
    assert calls[-1][1]["status"] == "busy"
    assert calls[-1][1]["current_task_id"] == "task-check"


def test_cancellation_checkpoint_discards_lease_and_blocks_later_progress(monkeypatch):
    calls = []
    with server.LEASES_LOCK:
        server.LEASES["task-cancelled"] = {
            "lease_token": "private-lease", "lease_version": 8,
            "lease_expires_at": time.time() + 120,
        }

    def fake_post(path, payload):
        calls.append((path, payload.copy()))
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        return {
            "accepted": True, "connector_id": "workbuddy-personal",
            "receipt_id": payload["heartbeat_id"], "status": "busy",
            "current_task_id": "task-cancelled", "cancel_requested": True,
            "cancel_reason": "task_cancelled_by_caller",
        }

    monkeypatch.setattr(server, "_post", fake_post)
    result = server.call_tool("workbuddy_check_task_cancellation", {"task_id": "task-cancelled"})
    assert result["isError"] is False
    payload = json.loads(result["content"][0]["text"])
    assert payload["should_stop"] is True
    assert payload["cancel_reason"] == "task_cancelled_by_caller"
    assert payload["local_lease_discarded"] is True
    assert "task-cancelled" not in server.LEASES

    progress = server.call_tool("workbuddy_progress_task", {
        "task_id": "task-cancelled", "sequence": 2, "message": "must not send",
    })
    assert progress["isError"] is True
    assert [path for path, _ in calls] == ["handshake", "heartbeat"]


def test_cancellation_checkpoint_requires_local_lease_before_network(monkeypatch):
    calls = []
    monkeypatch.setattr(server, "_post", lambda path, payload: calls.append(path) or {})
    result = server.call_tool("workbuddy_check_task_cancellation", {"task_id": "not-held"})
    assert result["isError"] is True
    assert "没有该任务的有效租约" in result["content"][0]["text"]
    assert calls == []


def test_cancellation_checkpoint_fails_closed_on_missing_boolean_and_keeps_lease(monkeypatch):
    with server.LEASES_LOCK:
        server.LEASES["task-unknown-cancel"] = {
            "lease_token": "private-lease", "lease_version": 9,
            "lease_expires_at": time.time() + 120,
        }

    def fake_post(path, payload):
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        return {
            "accepted": True, "connector_id": "workbuddy-personal",
            "receipt_id": payload["heartbeat_id"], "status": "busy",
            "current_task_id": "task-unknown-cancel",
        }

    monkeypatch.setattr(server, "_post", fake_post)
    result = server.call_tool("workbuddy_check_task_cancellation", {
        "task_id": "task-unknown-cancel",
    })
    assert result["isError"] is True
    assert "cancel_requested" in result["content"][0]["text"]
    assert "task-unknown-cancel" in server.LEASES


def test_cancellation_checkpoint_tool_is_registered_with_required_task_id():
    tool = next(item for item in server.TOOLS if item["name"] == "workbuddy_check_task_cancellation")
    assert tool["inputSchema"]["required"] == ["task_id"]
    assert "workbuddy_check_task_cancellation" in server.TOOL_FUNCS


@pytest.mark.parametrize(
    ("field", "wrong_value"),
    [
        ("connector_id", "another-connector"),
        ("current_task_id", "another-task"),
    ],
)
def test_cancellation_checkpoint_fails_closed_on_mismatched_receipt(
    monkeypatch, field, wrong_value
):
    task_id = "task-receipt-match"
    with server.LEASES_LOCK:
        server.LEASES[task_id] = {
            "lease_token": "private-lease", "lease_version": 10,
            "lease_expires_at": time.time() + 120,
        }

    calls = []

    def fake_post(path, payload):
        calls.append(path)
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        receipt = {
            "accepted": True,
            "connector_id": "workbuddy-personal",
            "receipt_id": payload["heartbeat_id"],
            "status": "busy",
            "current_task_id": task_id,
            "cancel_requested": True,
            "cancel_reason": "task_cancelled_by_caller",
        }
        receipt[field] = wrong_value
        return receipt

    monkeypatch.setattr(server, "_post", fake_post)
    result = server.call_tool(
        "workbuddy_check_task_cancellation", {"task_id": task_id}
    )

    assert result["isError"] is True
    assert "不匹配" in result["content"][0]["text"]
    assert task_id in server.LEASES
    assert calls == ["handshake", "heartbeat"]


def test_recovery_diagnostics_is_read_only_and_does_not_trigger_handshake(monkeypatch):
    calls = []
    snapshot_id = "a" * 64
    monkeypatch.setattr(server, "_post", lambda *_args: (_ for _ in ()).throw(AssertionError("no POST expected")))
    monkeypatch.setattr(server, "_get", lambda path: calls.append(path) or {
        "connector_id": "workbuddy-personal",
        "diagnostics_version": 4,
        "connection_state": "offline",
        "online": False,
        "recovery_snapshot_id": snapshot_id,
        "connection_state": "offline",
        "recovery": {
            "action": "reconnect", "retry_allowed": True,
            "retry_after_seconds": 2.0, "retry_at": 1764806402.0,
            "attempts_remaining": 7, "reason": "connection_offline",
            "automatic_actions_enabled": False,
        },
        "operator_decision": None,
    })

    result = server.call_tool("workbuddy_recovery_diagnostics", {})
    assert result["isError"] is False
    payload = json.loads(result["content"][0]["text"])
    assert payload["recovery_snapshot_id"] == snapshot_id
    assert calls == ["diagnostics"]
    assert "workbuddy_claim_task" not in calls


def test_record_recovery_decision_posts_only_receipt_and_validates_response(monkeypatch):
    calls = []
    snapshot_id = "b" * 64

    def fake_post(path, payload):
        calls.append((path, payload.copy()))
        return {
            "accepted": True,
            "connector_id": "workbuddy-personal",
            "snapshot_id": snapshot_id,
            "disposition": "deferred",
            "recorded_at": "2026-11-26T00:00:00+00:00",
            "action_executed": False,
            "automatic_actions_enabled": False,
        }

    monkeypatch.setattr(server, "_post", fake_post)
    monkeypatch.setattr(server, "_get", lambda path: {
        "connector_id": "workbuddy-personal",
        "diagnostics_version": 4,
        "connection_state": "offline",
        "online": False,
        "recovery_snapshot_id": snapshot_id,
        "recovery": {
            "action": "reconnect", "retry_allowed": True,
            "retry_after_seconds": 2.0, "retry_at": 1764806402.0,
            "attempts_remaining": 7, "reason": "connection_offline",
            "automatic_actions_enabled": False,
        },
        "operator_decision": None,
    })
    assert server.tool_recovery_diagnostics({})["isError"] is False
    result = server.call_tool("workbuddy_record_recovery_decision", {
        "snapshot_id": snapshot_id,
        "disposition": "deferred",
    })
    assert result["isError"] is False
    payload = json.loads(result["content"][0]["text"])
    assert payload["action_executed"] is False
    assert calls == [("recovery/decision", {
        "connector_id": "workbuddy-personal",
        "snapshot_id": snapshot_id,
        "disposition": "deferred",
    })]


@pytest.mark.parametrize(
    "arguments",
    [
        {"snapshot_id": "short", "disposition": "acknowledged"},
        {"snapshot_id": "c" * 64, "disposition": "execute"},
    ],
)
def test_record_recovery_decision_rejects_invalid_input_before_network(monkeypatch, arguments):
    calls = []
    monkeypatch.setattr(server, "_post", lambda *args: calls.append(args) or {})
    result = server.call_tool("workbuddy_record_recovery_decision", arguments)
    assert result["isError"] is True
    assert calls == []


def test_record_recovery_decision_fails_closed_on_mismatched_receipt(monkeypatch):
    snapshot_id = "d" * 64
    monkeypatch.setattr(server, "_post", lambda _path, _payload: {
        "accepted": True,
        "connector_id": "another-connector",
        "snapshot_id": snapshot_id,
        "disposition": "acknowledged",
        "recorded_at": "2026-12-04T00:00:00+00:00",
        "action_executed": False,
        "automatic_actions_enabled": False,
    })
    monkeypatch.setattr(server, "_get", lambda _path: {
        "connector_id": "workbuddy-personal",
        "diagnostics_version": 4,
        "connection_state": "offline",
        "online": False,
        "recovery_snapshot_id": snapshot_id,
        "recovery": {
            "action": "reconnect", "retry_allowed": True,
            "retry_after_seconds": 2.0, "retry_at": 1764806402.0,
            "attempts_remaining": 7, "reason": "connection_offline",
            "automatic_actions_enabled": False,
        },
        "operator_decision": None,
    })
    assert server.tool_recovery_diagnostics({})["isError"] is False
    result = server.call_tool("workbuddy_record_recovery_decision", {
        "snapshot_id": snapshot_id,
        "disposition": "acknowledged",
    })
    assert result["isError"] is True
    assert "failed closed" in result["content"][0]["text"]


def test_recovery_operator_tools_are_registered_with_strict_schema():
    by_name = {tool["name"]: tool for tool in server.TOOLS}
    assert "workbuddy_recovery_diagnostics" in by_name
    assert "workbuddy_record_recovery_decision" in by_name
    schema = by_name["workbuddy_record_recovery_decision"]["inputSchema"]
    assert schema["required"] == ["snapshot_id", "disposition"]
    assert schema["properties"]["disposition"]["enum"] == [
        "acknowledged", "deferred", "dismissed"
    ]


def test_handshake_cache_is_scoped_to_hub_url_connector_and_token(monkeypatch):
    calls = []

    def fake_post(path, payload):
        calls.append((path, payload.copy()))
        return {"accepted": True, "connector_id": payload["connector_id"]}

    monkeypatch.setattr(server, "_post", fake_post)
    server._ensure_handshake()
    server._ensure_handshake()
    assert [path for path, _ in calls] == ["handshake"]

    monkeypatch.setenv("A2A_WORKBUDDY_HUB_URL", "https://other-hub.example.test")
    server._ensure_handshake()
    assert [path for path, _ in calls] == ["handshake", "handshake"]

    monkeypatch.setenv("A2A_WORKBUDDY_CONNECTOR_TOKEN", "y" * 48)
    server._ensure_handshake()
    assert [path for path, _ in calls] == ["handshake", "handshake", "handshake"]

    monkeypatch.setenv("A2A_WORKBUDDY_CONNECTOR_ID", "workbuddy-secondary")
    server._ensure_handshake()
    assert [payload["connector_id"] for path, payload in calls] == [
        "workbuddy-personal", "workbuddy-personal", "workbuddy-personal",
        "workbuddy-secondary",
    ]


@pytest.mark.parametrize(
    ("field", "wrong_value", "message"),
    [
        ("connector_id", "other-connector", "identity"),
        ("status", "idle", "状态或任务"),
        ("current_task_id", "other-task", "状态或任务"),
        ("receipt_id", "wrong-receipt", "回执 ID"),
    ],
)
def test_heartbeat_fails_closed_on_mismatched_receipt(monkeypatch, field, wrong_value, message):
    def fake_post(path, payload):
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        response = {
            "accepted": True,
            "connector_id": "workbuddy-personal",
            "receipt_id": payload["heartbeat_id"],
            "status": payload["status"],
            "current_task_id": payload["current_task_id"],
            "cancel_requested": False,
            "cancel_reason": None,
        }
        response[field] = wrong_value
        return response

    monkeypatch.setattr(server, "_post", fake_post)
    result = server.call_tool("workbuddy_heartbeat", {"status": "busy", "current_task_id": "task-123"})
    assert result["isError"] is True
    assert message in result["content"][0]["text"]


def test_presence_status_fails_closed_on_identity_mismatch(monkeypatch):
    monkeypatch.setattr(server, "_post", lambda *_args: {
        "accepted": True, "connector_id": "workbuddy-personal",
    })
    monkeypatch.setattr(server, "_get", lambda _path: {
        "connector_id": "another-connector", "online": True, "status": "idle",
    })
    result = server.call_tool("workbuddy_connector_status", {})
    assert result["isError"] is True
    assert "identity mismatch" in result["content"][0]["text"]
    assert server.HANDSHAKE_READY is False


def test_failed_handshake_does_not_cache_readiness(monkeypatch):
    monkeypatch.setattr(server, "_post", lambda *_args: {
        "accepted": True, "connector_id": "another-connector",
    })
    with pytest.raises(RuntimeError, match="identity"):
        server._ensure_handshake()
    assert server.HANDSHAKE_READY is False
    assert server.HANDSHAKE_CACHE_KEY is None


# T197–T200: malformed MCP inputs must fail closed before network or state mutation.

@pytest.mark.parametrize("status", [None, [], {}, 1, True])
def test_t197_heartbeat_rejects_non_string_status_without_type_error_or_network(monkeypatch, status):
    calls = []
    monkeypatch.setattr(server, "_post", lambda path, payload: calls.append((path, payload)))
    result = server.call_tool("workbuddy_heartbeat", {"status": status})
    assert result["isError"] is True
    assert "TypeError" not in result["content"][0]["text"]
    assert "unhashable" not in result["content"][0]["text"]
    assert calls == []


@pytest.mark.parametrize("disposition", [None, [], {}, 1, True])
def test_t198_recovery_decision_rejects_non_string_disposition_without_type_error_or_write(monkeypatch, disposition):
    calls = []
    monkeypatch.setattr(server, "_post", lambda path, payload: calls.append((path, payload)))
    result = server.call_tool("workbuddy_record_recovery_decision", {
        "snapshot_id": "a" * 64,
        "disposition": disposition,
    })
    assert result["isError"] is True
    assert "TypeError" not in result["content"][0]["text"]
    assert "unhashable" not in result["content"][0]["text"]
    assert calls == []
    assert server.LAST_RECOVERY_SNAPSHOT is None

@pytest.mark.parametrize("disposition", [None, [], {}, 1, True])
def test_t198_recovery_decision_rejects_malformed_disposition_with_current_snapshot_before_write(
    monkeypatch, disposition
):
    # Seed a valid current snapshot first: without this state, the missing-snapshot
    # guard can mask removal of the disposition validator.
    snapshot_id = "e" * 64
    diagnostics_calls = []
    write_calls = []

    monkeypatch.setattr(server, "_get", lambda path: diagnostics_calls.append(path) or {
        "connector_id": "workbuddy-personal",
        "diagnostics_version": 4,
        "connection_state": "offline",
        "online": False,
        "recovery_snapshot_id": snapshot_id,
        "recovery": {
            "action": "reconnect", "retry_allowed": True,
            "retry_after_seconds": 2.0, "retry_at": 1764806402.0,
            "attempts_remaining": 7, "reason": "connection_offline",
            "automatic_actions_enabled": False,
        },
        "operator_decision": None,
    })
    monkeypatch.setattr(
        server, "_post",
        lambda path, payload: write_calls.append((path, payload.copy())) or {},
    )

    diagnostics = server.call_tool("workbuddy_recovery_diagnostics", {})
    assert diagnostics["isError"] is False
    assert diagnostics_calls == ["diagnostics"]
    assert server.LAST_RECOVERY_SNAPSHOT is not None
    assert server.LAST_RECOVERY_SNAPSHOT[1] == snapshot_id

    result = server.call_tool("workbuddy_record_recovery_decision", {
        "snapshot_id": snapshot_id,
        "disposition": disposition,
    })
    assert result["isError"] is True
    assert "disposition" in result["content"][0]["text"]
    assert write_calls == []
    # A rejected input must not consume the operator's still-current snapshot.
    assert server.LAST_RECOVERY_SNAPSHOT is not None
    assert server.LAST_RECOVERY_SNAPSHOT[1] == snapshot_id



@pytest.mark.parametrize("arguments", [None, [], "not-an-object", 1, True])
def test_t199_call_tool_rejects_non_object_arguments_with_controlled_mcp_error(monkeypatch, arguments):
    calls = []
    monkeypatch.setattr(server, "_post", lambda path, payload: calls.append((path, payload)))
    result = server.call_tool("workbuddy_heartbeat", arguments)
    assert result["isError"] is True
    assert result["content"][0]["text"] == "工具参数必须是对象"
    assert calls == []


@pytest.mark.parametrize("handshake", [
    None,
    [],
    {"accepted": 1, "connector_id": "workbuddy-personal"},
    {"accepted": True},
    {"accepted": True, "connector_id": "attacker-connector"},
])
def test_t200_handshake_rejects_malformed_receipts_without_caching_or_claiming(monkeypatch, handshake):
    calls = []

    def fake_post(path, payload):
        calls.append(path)
        return handshake

    monkeypatch.setattr(server, "_post", fake_post)
    result = server.call_tool("workbuddy_claim_task", {})
    assert result["isError"] is True
    assert calls == ["handshake"]
    assert server.HANDSHAKE_READY is False
    assert server.HANDSHAKE_CACHE_KEY is None
    assert server.LEASES == {}


# T201–T204 — validate negotiated connector receipts before accepting connection state.

@pytest.mark.parametrize("receipt", [
    {"accepted": True, "connector_id": "workbuddy-personal", "protocol_version": "2.0"},
    {"accepted": True, "connector_id": "workbuddy-personal", "client_version": "9.9"},
    {"accepted": True, "connector_id": "workbuddy-personal", "receipt_id": "bad" + chr(10) + "receipt"},
    {"accepted": True, "connector_id": "workbuddy-personal", "supported_protocol_versions": ["2.0"]},
    {"accepted": True, "connector_id": "workbuddy-personal", "allowed_agent_ids": ["echo", "../escape"]},
    {"accepted": True, "connector_id": "workbuddy-personal", "capabilities": ["claim", "claim"]},
    {"accepted": True, "connector_id": "workbuddy-personal", "unsupported_capabilities": ["claim"], "capabilities": ["claim"]},
    {"accepted": True, "connector_id": "workbuddy-personal", "heartbeat_interval_seconds": True},
    {"accepted": True, "connector_id": "workbuddy-personal", "presence_ttl_seconds": 99999},
    {"accepted": True, "connector_id": "workbuddy-personal", "server_time": "not-a-time"},
])
def test_t201_handshake_rejects_malformed_negotiated_receipts_without_caching(monkeypatch, receipt):
    monkeypatch.setattr(server, "_post", lambda *_args: receipt)
    with pytest.raises(RuntimeError):
        server._ensure_handshake()
    assert server.HANDSHAKE_READY is False
    assert server.HANDSHAKE_CACHE_KEY is None


def test_t201_handshake_accepts_bounded_negotiated_receipt_and_caches(monkeypatch):
    receipt = {
        "accepted": True, "connector_id": "workbuddy-personal",
        "protocol_version": "1.0", "client_version": "1.0.0",
        "receipt_id": "hs-001", "supported_protocol_versions": ["1.0"],
        "allowed_agent_ids": ["echo", "codex"], "capabilities": ["claim", "heartbeat"],
        "unsupported_capabilities": ["cancel"], "heartbeat_interval_seconds": 30,
        "presence_ttl_seconds": 90, "lease_seconds": 300,
        "server_time": "2026-11-30T12:00:00Z",
    }
    calls = []
    monkeypatch.setattr(server, "_post", lambda path, payload: calls.append(path) or receipt)
    assert server._ensure_handshake()["receipt_id"] == "hs-001"
    cached = server._ensure_handshake()
    assert cached["cached"] is True
    assert calls == ["handshake"]
    assert calls == ["handshake"]


@pytest.mark.parametrize("presence", [
    {"connector_id": "workbuddy-personal", "online": True, "status": "unknown"},
    {"connector_id": "workbuddy-personal", "online": True, "status": []},
    {"connector_id": "workbuddy-personal", "online": True, "last_status": "offline"},
    {"connector_id": "workbuddy-personal", "online": True, "last_status": {}},
    {"connector_id": "workbuddy-personal", "online": True, "current_task_id": "bad" + chr(10) + "key"},
    {"connector_id": "workbuddy-personal", "online": True, "last_seen_at": "yesterday"},
    {"connector_id": "workbuddy-personal", "online": True, "ttl_seconds": True},
    {"connector_id": "workbuddy-personal", "online": True, "seconds_since_seen": float("nan")},
    {"connector_id": "workbuddy-personal", "online": True, "capabilities": ["claim", 7]},
])
def test_t202_presence_rejects_malformed_operational_metadata(monkeypatch, presence):
    monkeypatch.setattr(server, "_post", lambda *_args: {"accepted": True, "connector_id": "workbuddy-personal"})
    monkeypatch.setattr(server, "_get", lambda *_args: presence)
    result = server.call_tool("workbuddy_connector_status", {})
    assert result["isError"] is True
    assert "Hub presence response contains invalid operational metadata" in result["content"][0]["text"]
    assert server.HANDSHAKE_READY is True


def test_t202_presence_accepts_valid_offline_snapshot_and_metadata(monkeypatch):
    monkeypatch.setattr(server, "_post", lambda *_args: {"accepted": True, "connector_id": "workbuddy-personal"})
    monkeypatch.setattr(server, "_get", lambda *_args: {
        "connector_id": "workbuddy-personal", "online": False, "status": "offline",
        "last_status": "busy", "current_task_id": None,
        "first_seen_at": "2026-11-30T11:00:00Z", "last_seen_at": "2026-11-30T11:01:00+00:00",
        "seconds_since_seen": 120, "ttl_seconds": 90, "capabilities": ["claim", "heartbeat"],
    })
    result = server.call_tool("workbuddy_connector_status", {})
    assert result["isError"] is False
    assert '"online": false' in result["content"][0]["text"]


@pytest.mark.parametrize("field,value", [
    ("heartbeat_seq", True), ("heartbeat_seq", 0),
    ("server_time", "invalid-time"), ("next_heartbeat_seconds", False),
    ("next_heartbeat_seconds", 0), ("presence_ttl_seconds", 99999),
])
def test_t203_heartbeat_rejects_malformed_server_metadata(monkeypatch, field, value):
    def fake_post(path, payload):
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        return {
            "accepted": True, "connector_id": payload["connector_id"],
            "receipt_id": payload["heartbeat_id"], "status": payload["status"],
            "current_task_id": payload.get("current_task_id"), "cancel_requested": False,
            "cancel_reason": None, field: value,
        }
    monkeypatch.setattr(server, "_post", fake_post)
    result = server.call_tool("workbuddy_heartbeat", {"status": "idle"})
    assert result["isError"] is True
    assert "回执" in result["content"][0]["text"]


def test_t203_heartbeat_accepts_valid_server_metadata(monkeypatch):
    def fake_post(path, payload):
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        return {
            "accepted": True, "connector_id": payload["connector_id"],
            "receipt_id": payload["heartbeat_id"], "status": payload["status"],
            "current_task_id": None, "cancel_requested": False, "cancel_reason": None,
            "heartbeat_seq": 2, "server_time": "2026-11-30T12:00:00Z",
            "next_heartbeat_seconds": 30, "presence_ttl_seconds": 90,
        }
    monkeypatch.setattr(server, "_post", fake_post)
    assert server.call_tool("workbuddy_heartbeat", {"status": "idle"})["isError"] is False


def test_t204_connection_check_rejects_malformed_final_presence_without_claim_or_lease_mutation(monkeypatch):
    with server.LEASES_LOCK:
        server.LEASES["preexisting"] = {
            "lease_token": "local-private-token", "lease_version": 2,
            "lease_expires_at": time.time() + 120,
        }
    posts, gets = [], []
    def fake_post(path, payload):
        posts.append(path)
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        return {
            "accepted": True, "connector_id": payload["connector_id"],
            "receipt_id": payload["heartbeat_id"], "status": "idle",
            "current_task_id": None, "cancel_requested": False, "cancel_reason": None,
        }
    def fake_get(path):
        gets.append(path)
        if len(gets) == 1:
            return {"connector_id": "workbuddy-personal", "online": False, "status": "offline"}
        return {"connector_id": "workbuddy-personal", "online": True, "status": "unexpected"}
    monkeypatch.setattr(server, "_post", fake_post)
    monkeypatch.setattr(server, "_get", fake_get)
    result = server.call_tool("workbuddy_connection_check", {})
    assert result["isError"] is True
    assert "最终 presence 元数据无效" in result["content"][0]["text"]
    assert posts == ["handshake", "heartbeat"]
    assert gets == ["presence", "presence"]
    assert set(server.LEASES) == {"preexisting"}
    assert "local-private-token" not in result["content"][0]["text"]


# T205–T208 — transport auth invalidation, session isolation and strict stdio envelopes.

@pytest.mark.parametrize(("method", "path", "status"), [
    ("get", "presence", 401), ("get", "diagnostics", 403),
    ("post", "claim", 426), ("post", "heartbeat", 409),
])
def test_t205_auth_or_protocol_http_rejection_invalidates_cached_handshake(monkeypatch, method, path, status):
    import io
    import urllib.error
    server.HANDSHAKE_READY = True
    server.HANDSHAKE_CACHE_KEY = server._handshake_cache_key()
    class FailingOpener:
        def open(self, *_args, **_kwargs):
            raise urllib.error.HTTPError("https://hub.example.test/test", status, "rejected", {}, io.BytesIO(b'{"detail":"rejected"}'))
    monkeypatch.setattr(server.urllib.request, "build_opener", lambda *_args: FailingOpener())
    with pytest.raises(RuntimeError, match=f"HTTP {status}"):
        server._get(path) if method == "get" else server._post(path, {})
    assert server.HANDSHAKE_READY is False
    assert server.HANDSHAKE_CACHE_KEY is None


@pytest.mark.parametrize(("path", "status"), [
    ("tasks/task-1/progress", 409), ("tasks/task-1/result", 500),
    ("claim", 503), ("handshake", 401),
])
def test_t205_non_auth_conflict_or_handshake_failure_does_not_invalidate_cached_state(monkeypatch, path, status):
    import io
    import urllib.error
    server.HANDSHAKE_READY = True
    server.HANDSHAKE_CACHE_KEY = server._handshake_cache_key()
    class FailingOpener:
        def open(self, *_args, **_kwargs):
            raise urllib.error.HTTPError("https://hub.example.test/test", status, "rejected", {}, io.BytesIO(b'{"detail":"rejected"}'))
    monkeypatch.setattr(server.urllib.request, "build_opener", lambda *_args: FailingOpener())
    with pytest.raises(RuntimeError):
        server._post(path, {})
    assert server.HANDSHAKE_READY is True
    assert server.HANDSHAKE_CACHE_KEY == server._handshake_cache_key()


def test_t206_connector_status_clears_stale_lease_on_config_rotation_and_prevents_reuse(monkeypatch):
    calls = []
    task = {"id": "task-rotation-status", "agentId": "codex", "status": {"state": "submitted"}, "history": []}
    old_lease_token = "old-hub-private-lease-from-config-a"

    def fake_post(path, payload):
        calls.append((path, payload))
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        if path == "claim":
            return {"claimed": True, "task": task, "lease": {
                "lease_token": old_lease_token, "lease_version": 4, "lease_expires_at": time.time() + 120}}
        if path == "tasks/task-rotation-status/start":
            return {"id": "task-rotation-status", "status": {"state": "running"}}
        raise AssertionError("unexpected network call: " + path)

    monkeypatch.setattr(server, "_post", fake_post)
    monkeypatch.setattr(server, "_get", lambda path: {
        "connector_id": "workbuddy-personal", "online": True, "status": "idle"
    } if path == "presence" else (_ for _ in ()).throw(AssertionError(path)))

    claimed = server.call_tool("workbuddy_claim_task", {})
    assert claimed["isError"] is False
    assert server.LEASES["task-rotation-status"]["lease_token"] == old_lease_token
    config_a_key = server._handshake_cache_key()
    assert server.LEASES_CONFIG_KEY == config_a_key

    # A status-only operation performs a handshake but does not enter _lease().
    monkeypatch.setenv("A2A_WORKBUDDY_HUB_URL", "https://different-hub.example.test")
    status = server.call_tool("workbuddy_connector_status", {})
    assert status["isError"] is False
    assert server.LEASES == {}
    assert server.LEASES_CONFIG_KEY is None

    # Returning to config A must not make the old A lease valid again.
    monkeypatch.setenv("A2A_WORKBUDDY_HUB_URL", "https://hub.example.test")
    started = server.call_tool("workbuddy_start_task", {"task_id": "task-rotation-status"})
    assert started["isError"] is True
    assert "没有该任务的有效租约" in started["content"][0]["text"]
    assert not any(path == "tasks/task-rotation-status/start" for path, _payload in calls)
    assert old_lease_token not in repr(calls)
    assert server.LEASES == {}
    assert server.LEASES_CONFIG_KEY is None


def test_t206_connector_config_change_discards_local_lease_before_network_use(monkeypatch):
    calls = []
    task = {"id": "task-bound", "agentId": "codex", "status": {"state": "submitted"}, "history": []}
    def fake_post(path, payload):
        calls.append(path)
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        if path == "claim":
            return {"claimed": True, "task": task, "lease": {
                "lease_token": "old-hub-private-lease", "lease_version": 3, "lease_expires_at": time.time() + 120}}
        raise AssertionError("unexpected network call: " + path)
    monkeypatch.setattr(server, "_post", fake_post)
    assert server.tool_claim({})["isError"] is False
    assert server.LEASES_CONFIG_KEY == server._handshake_cache_key()
    monkeypatch.setenv("A2A_WORKBUDDY_HUB_URL", "https://different-hub.example.test")
    started = server.call_tool("workbuddy_start_task", {"task_id": "task-bound"})
    assert started["isError"] is True
    assert "配置已变化" in started["content"][0]["text"]
    assert "old-hub-private-lease" not in started["content"][0]["text"]
    assert calls == ["handshake", "claim"]
    assert server.LEASES == {}
    assert server.LEASES_CONFIG_KEY is None


def test_t206_claim_does_not_register_lease_if_connector_config_changes_midflight(monkeypatch):
    task = {"id": "task-race", "agentId": "codex", "status": {"state": "submitted"}, "history": []}
    def fake_post(path, payload):
        if path == "handshake":
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        if path == "claim":
            monkeypatch.setenv("A2A_WORKBUDDY_CONNECTOR_TOKEN", "y" * 48)
            return {"claimed": True, "task": task, "lease": {
                "lease_token": "old-token", "lease_version": 1, "lease_expires_at": time.time() + 120}}
        raise AssertionError(path)
    monkeypatch.setattr(server, "_post", fake_post)
    result = server.call_tool("workbuddy_claim_task", {})
    assert result["isError"] is True
    assert "配置在领取期间发生变化" in result["content"][0]["text"]
    assert server.LEASES == {}
    assert server.LEASES_CONFIG_KEY is None


@pytest.mark.parametrize("age", [-1, True, float("nan"), float("inf"), 10**4000, "12", None])
def test_t207_presence_age_rejects_invalid_or_unrepresentable_numbers(monkeypatch, age):
    monkeypatch.setattr(server, "_post", lambda *_args: {"accepted": True, "connector_id": "workbuddy-personal"})
    monkeypatch.setattr(server, "_get", lambda *_args: {"connector_id": "workbuddy-personal", "online": True, "seconds_since_seen": age})
    result = server.call_tool("workbuddy_connector_status", {})
    assert result["isError"] is True
    assert "invalid operational metadata" in result["content"][0]["text"]
    assert "OverflowError" not in result["content"][0]["text"]


def test_t207_presence_age_accepts_safe_integer_and_fractional_values(monkeypatch):
    monkeypatch.setattr(server, "_post", lambda *_args: {"accepted": True, "connector_id": "workbuddy-personal"})
    for age in (0, 0.5, 2**53 - 1):
        monkeypatch.setattr(server, "_get", lambda _path, value=age: {"connector_id": "workbuddy-personal", "online": True, "seconds_since_seen": value})
        assert server.call_tool("workbuddy_connector_status", {})["isError"] is False


@pytest.mark.parametrize("message", [
    {"id": 1, "jsonrpc": "1.0", "method": "tools/list"},
    {"id": 1, "jsonrpc": "2.0", "method": "tools/list", "params": []},
    {"id": 1, "jsonrpc": "2.0", "method": "tools/call", "params": {"name": "workbuddy_claim_task", "arguments": []}},
    {"id": 1, "jsonrpc": "2.0", "method": "tools/call", "params": {"name": 7, "arguments": {}}},
    {"id": True, "jsonrpc": "2.0", "method": "ping"},
])
def test_t208_malformed_jsonrpc_envelopes_are_rejected_before_tool_dispatch(monkeypatch, message):
    writes = []
    monkeypatch.setattr(server, "_write", writes.append)
    monkeypatch.setattr(server, "call_tool", lambda *_args: pytest.fail("tool dispatch must not run"))
    server._handle(message)
    assert len(writes) == 1
    assert writes[0]["error"]["code"] in {-32600, -32602}
    assert writes[0]["id"] in {None, 1}


def test_t208_initialize_requires_string_protocol_version(monkeypatch):
    writes = []
    monkeypatch.setattr(server, "_write", writes.append)
    server._handle({"jsonrpc": "2.0", "id": 3, "method": "initialize", "params": {"protocolVersion": []}})
    assert writes == [{"jsonrpc": "2.0", "id": 3, "error": {"code": -32602, "message": "Invalid params"}}]


def test_t208_notifications_are_silent_and_valid_tool_calls_dispatch(monkeypatch):
    writes, calls = [], []
    monkeypatch.setattr(server, "_write", writes.append)
    monkeypatch.setattr(server, "call_tool", lambda name, args: calls.append((name, args)) or {"isError": False})
    server._handle({"jsonrpc": "2.0", "method": "notifications/initialized"})
    assert writes == []
    server._handle({"jsonrpc": "2.0", "id": "req-1", "method": "tools/call",
                    "params": {"name": "workbuddy_claim_task", "arguments": {}}})
    assert calls == [("workbuddy_claim_task", {})]
    assert writes == [{"jsonrpc": "2.0", "id": "req-1", "result": {"isError": False}}]


def test_t206_claim_stops_before_network_if_config_changes_after_handshake(monkeypatch):
    calls = []
    def fake_post(path, payload):
        calls.append(path)
        if path == "handshake":
            monkeypatch.setenv("A2A_WORKBUDDY_HUB_URL", "https://rotated-hub.example.test")
            return {"accepted": True, "connector_id": "workbuddy-personal"}
        raise AssertionError("claim must not be sent after handshake config changed")
    monkeypatch.setattr(server, "_post", fake_post)
    result = server.call_tool("workbuddy_claim_task", {})
    assert result["isError"] is True
    assert "握手后发生变化" in result["content"][0]["text"]
    assert calls == ["handshake"]
    assert server.LEASES == {}


def test_t208_jsonrpc_rejects_fractional_numeric_request_ids(monkeypatch):
    writes = []
    monkeypatch.setattr(server, "_write", writes.append)
    server._handle({"jsonrpc": "2.0", "id": 1.5, "method": "ping"})
    assert writes == [{"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid Request"}}]


@pytest.mark.parametrize("request_id", [None, True, 1.5, [], {}])
def test_t209_jsonrpc_rejects_null_fractional_and_non_scalar_request_ids(monkeypatch, request_id):
    writes = []
    monkeypatch.setattr(server, "_write", writes.append)
    server._handle({"jsonrpc": "2.0", "id": request_id, "method": "ping"})
    assert writes == [{
        "jsonrpc": "2.0", "id": None,
        "error": {"code": -32600, "message": "Invalid Request"},
    }]


def test_t209_jsonrpc_accepts_string_and_integer_request_ids(monkeypatch):
    writes = []
    monkeypatch.setattr(server, "_write", writes.append)
    server._handle({"jsonrpc": "2.0", "id": "req-209", "method": "ping"})
    server._handle({"jsonrpc": "2.0", "id": 209, "method": "ping"})
    assert [item["id"] for item in writes] == ["req-209", 209]
    assert all("result" in item for item in writes)


def test_t210_stdio_rejects_duplicate_keys_at_any_object_depth():
    payload = '{"jsonrpc":"2.0","id":1,"method":"ping","params":{"x":1,"x":2}}\n'
    proc = subprocess.run(
        [sys.executable, str(ROOT / "workbuddy_mcp_server.py")],
        input=payload, capture_output=True, text=True, encoding="utf-8",
        timeout=10, cwd=str(ROOT), env=os.environ.copy(),
    )
    replies = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    assert replies == [{
        "jsonrpc": "2.0", "id": None,
        "error": {"code": -32700, "message": "Parse error"},
    }]


def test_t211_stdio_returns_parse_error_and_invalid_root_response():
    payload = '{"jsonrpc":\n[]\n'
    proc = subprocess.run(
        [sys.executable, str(ROOT / "workbuddy_mcp_server.py")],
        input=payload, capture_output=True, text=True, encoding="utf-8",
        timeout=10, cwd=str(ROOT), env=os.environ.copy(),
    )
    replies = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    assert [item["error"]["code"] for item in replies] == [-32700, -32600]
    assert all(item["id"] is None for item in replies)


def test_t212_stdio_rejects_oversized_line_and_recovers_for_next_request():
    # Pin the protocol's normative boundary; do not derive the fixture from the
    # implementation constant, or a limit-increase regression would self-mask.
    assert server.MAX_STDIO_LINE_CHARS == 1_048_576
    oversized = " " * (1_048_576 + 1) + "\n"
    payload = oversized + json.dumps({"jsonrpc": "2.0", "id": "after-limit", "method": "ping"}) + "\n"
    proc = subprocess.run(
        [sys.executable, str(ROOT / "workbuddy_mcp_server.py")],
        input=payload, capture_output=True, text=True, encoding="utf-8",
        timeout=15, cwd=str(ROOT), env=os.environ.copy(),
    )
    replies = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    assert replies == [
        {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid Request"}},
        {"jsonrpc": "2.0", "id": "after-limit", "result": {}},
    ]


def test_t212_stdio_drains_multi_chunk_oversized_line_without_protocol_desync():
    # More than two read chunks ensures the drain loop, not just a trailing
    # blank line, is exercised. The next valid request must remain aligned.
    oversized = " " * (2 * 1_048_576 + 257) + "\n"
    payload = oversized + json.dumps({"jsonrpc": "2.0", "id": "after-multichunk", "method": "ping"}) + "\n"
    proc = subprocess.run(
        [sys.executable, str(ROOT / "workbuddy_mcp_server.py")],
        input=payload, capture_output=True, text=True, encoding="utf-8",
        timeout=20, cwd=str(ROOT), env=os.environ.copy(),
    )
    replies = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    assert replies == [
        {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid Request"}},
        {"jsonrpc": "2.0", "id": "after-multichunk", "result": {}},
    ]


# T213–T216 — strict JSON numeric, nesting, integer-size and Unicode-scalar parsing.

@pytest.mark.parametrize("number", ["NaN", "Infinity", "-Infinity", "1e400", "-1e400"])
def test_t213_stdio_rejects_non_finite_json_numbers_and_recovers(number):
    payload = (
        '{"jsonrpc":"2.0","id":1,"method":"ping","params":{"value":'
        + number + '}}\n'
        + '{"jsonrpc":"2.0","id":"after-number","method":"ping"}\n'
    )
    proc = subprocess.run(
        [sys.executable, str(ROOT / "workbuddy_mcp_server.py")],
        input=payload, capture_output=True, text=True, encoding="utf-8",
        timeout=10, cwd=str(ROOT), env=os.environ.copy(),
    )
    replies = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    assert replies == [
        {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}},
        {"jsonrpc": "2.0", "id": "after-number", "result": {}},
    ]
    assert proc.returncode == 0


def test_t214_stdio_contains_deep_json_recursion_error_and_recovers():
    nested = "[" * 10000 + "0" + "]" * 10000
    payload = (
        '{"jsonrpc":"2.0","id":1,"method":"ping","params":{"nested":'
        + nested + "}}\n"
        + '{"jsonrpc":"2.0","id":"after-depth","method":"ping"}\n'
    )
    proc = subprocess.run(
        [sys.executable, str(ROOT / "workbuddy_mcp_server.py")],
        input=payload, capture_output=True, text=True, encoding="utf-8",
        timeout=10, cwd=str(ROOT), env=os.environ.copy(),
    )
    replies = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    assert replies == [
        {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}},
        {"jsonrpc": "2.0", "id": "after-depth", "result": {}},
    ]
    assert proc.returncode == 0


def test_t215_stdio_rejects_oversized_integer_token_and_recovers():
    payload = (
        '{"jsonrpc":"2.0","id":1,"method":"ping","params":{"value":'
        + ("9" * 129) + "}}\n"
        + '{"jsonrpc":"2.0","id":"after-int","method":"ping"}\n'
    )
    proc = subprocess.run(
        [sys.executable, str(ROOT / "workbuddy_mcp_server.py")],
        input=payload, capture_output=True, text=True, encoding="utf-8",
        timeout=10, cwd=str(ROOT), env=os.environ.copy(),
    )
    replies = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    assert replies == [
        {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}},
        {"jsonrpc": "2.0", "id": "after-int", "result": {}},
    ]
    assert proc.returncode == 0


@pytest.mark.parametrize("raw_value", ['"\\ud800"', '{"\\ud800":"value"}'])
def test_t216_stdio_rejects_unpaired_surrogate_strings_and_recovers(raw_value):
    payload = (
        '{"jsonrpc":"2.0","id":1,"method":"ping","params":{"value":'
        + raw_value + "}}\n"
        + '{"jsonrpc":"2.0","id":"after-surrogate","method":"ping"}\n'
    )
    proc = subprocess.run(
        [sys.executable, str(ROOT / "workbuddy_mcp_server.py")],
        input=payload, capture_output=True, text=True, encoding="utf-8",
        timeout=10, cwd=str(ROOT), env=os.environ.copy(),
    )
    replies = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    assert replies == [
        {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}},
        {"jsonrpc": "2.0", "id": "after-surrogate", "result": {}},
    ]
    assert proc.returncode == 0


# T217–T220 — bounded JSON parser complexity and scanner correctness.

def test_t217_stdio_json_nesting_limit_has_exact_boundary():
    server._validate_stdio_json_limits("[" * 64 + "0" + "]" * 64)
    with pytest.raises(ValueError, match="nesting depth"):
        server._validate_stdio_json_limits("[" * 65 + "0" + "]" * 65)


def test_t218_stdio_json_string_limit_has_exact_boundary():
    server._validate_stdio_json_limits('"' + ("a" * 262_144) + '"')
    with pytest.raises(ValueError, match="string exceeds"):
        server._validate_stdio_json_limits('"' + ("a" * 262_145) + '"')


def test_t219_stdio_json_structural_token_limit_has_exact_boundary():
    # Two brackets plus 99,998 commas equals the 100,000-token budget.
    server._validate_stdio_json_limits("[" + ("," * 99_998) + "]")
    with pytest.raises(ValueError, match="structural token count"):
        server._validate_stdio_json_limits("[" + ("," * 99_999) + "]")


def test_t220_stdio_json_aggregate_string_budget_and_escaped_delimiters():
    # Quotes, escaped backslashes, braces and commas inside strings are not
    # structural tokens and must not alter nesting accounting.
    server._validate_stdio_json_limits(r'{"value":"quote: \" ] } , and slash \\ ok"}')
    aggregate_at_limit = '["' + ("a" * 200_000) + '","' + ("b" * 200_000) + '","' + ("c" * 124_288) + '"]'
    server._validate_stdio_json_limits(aggregate_at_limit)
    aggregate_over = '["' + ("a" * 200_000) + '","' + ("b" * 200_000) + '","' + ("c" * 124_289) + '"]'
    with pytest.raises(ValueError, match="aggregate character limit"):
        server._validate_stdio_json_limits(aggregate_over)


@pytest.mark.parametrize("raw_json", [
    '{"value":' + ('[' * 65) + '0' + (']' * 65) + '}',
    '{"value":"' + ('x' * 262_145) + '"}',
    '[' + (',' * 99_999) + ']',
    '["' + ('a' * 200_000) + '","' + ('b' * 200_000) + '","' + ('c' * 124_289) + '"]',
])
def test_t217_t220_stdio_complexity_limits_reject_line_and_recover(raw_json):
    payload = (
        raw_json + "\n"
        + '{"jsonrpc":"2.0","id":"after-complexity","method":"ping"}\n'
    )
    proc = subprocess.run(
        [sys.executable, str(ROOT / "workbuddy_mcp_server.py")],
        input=payload, capture_output=True, text=True, encoding="utf-8",
        timeout=15, cwd=str(ROOT), env=os.environ.copy(),
    )
    replies = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    assert replies == [
        {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}},
        {"jsonrpc": "2.0", "id": "after-complexity", "result": {}},
    ]
    assert proc.returncode == 0



# T221–T224 — strict scanner structure validation and per-line recovery.

def test_t221_stdio_scanner_rejects_mismatched_container_types():
    with pytest.raises(ValueError, match="delimiters do not match"):
        server._validate_stdio_json_limits('{"items":[1,2}}')


@pytest.mark.parametrize("raw_json", ["]", "}", "[]]"])
def test_t222_stdio_scanner_rejects_unmatched_closing_delimiters(raw_json):
    with pytest.raises(ValueError, match="delimiters do not match"):
        server._validate_stdio_json_limits(raw_json)


@pytest.mark.parametrize("raw_json", [
    '"unterminated',
    '"dangling\\',
    '{"items":[1,2]',
])
def test_t223_stdio_scanner_rejects_unterminated_lexical_state(raw_json):
    with pytest.raises(ValueError, match="not terminated"):
        server._validate_stdio_json_limits(raw_json)


def test_t224_stdio_scanner_recovers_after_consecutive_malformed_lines():
    payload = (
        '{"items":[1,2}}\n'
        + '"unterminated\n'
        + '{"items":[1,2]\n'
        + '{"jsonrpc":"2.0","id":"after-malformed-batch","method":"ping"}\n'
    )
    proc = subprocess.run(
        [sys.executable, str(ROOT / "workbuddy_mcp_server.py")],
        input=payload, capture_output=True, text=True, encoding="utf-8",
        timeout=15, cwd=str(ROOT), env=os.environ.copy(),
    )
    replies = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    assert replies == [
        {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}},
        {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}},
        {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}},
        {"jsonrpc": "2.0", "id": "after-malformed-batch", "result": {}},
    ]
    assert proc.returncode == 0


# T225–T228: scanner/decoder agreement, UTF-8 framing, diagnostics, and bounded rejects.

def _strict_stdlib_decode_for_t225(raw_json):
    value = json.loads(
        raw_json,
        object_pairs_hook=server._unique_json_object,
        parse_constant=server._reject_json_constant,
        parse_float=server._finite_json_float,
        parse_int=server._bounded_json_int,
    )
    server._validate_json_unicode_scalars(value)
    return value


def test_t225_scanner_rejections_are_always_rejected_by_strict_decoder():
    from itertools import product

    alphabet = '[]{}:,"\\\\01atf nul'
    checked = 0
    for length in range(5):
        for chars in product(alphabet, repeat=length):
            raw_json = ''.join(chars)
            try:
                server._validate_stdio_json_limits(raw_json)
            except ValueError:
                with pytest.raises((json.JSONDecodeError, ValueError, RecursionError)):
                    _strict_stdlib_decode_for_t225(raw_json)
            checked += 1
    assert checked > 10_000

    valid_corpus = [
        '{}', '[]', '{"a":[1,2,{"b":"quoted"}]}',
        '{"unicode":"中文🙂","number":1.25,"bool":true,"nil":null}',
        '[true,false,null,-12,0,3.5]',
    ]
    for raw_json in valid_corpus:
        server._validate_stdio_json_limits(raw_json)
        _strict_stdlib_decode_for_t225(raw_json)


def test_t226_stdio_preserves_multibyte_utf8_ids_and_drains_oversized_unicode_frame():
    large_id = "界🙂" * 30_000
    valid = json.dumps(
        {"jsonrpc": "2.0", "id": large_id, "method": "ping"},
        ensure_ascii=False, separators=(",", ":"),
    )
    oversized = '{"jsonrpc":"2.0","id":"超长' + ("界🙂" * (server.MAX_STDIO_LINE_CHARS // 2)) + '"}'
    payload = (valid + "\n" + oversized + "\n"
               + '{"jsonrpc":"2.0","id":"after-utf8","method":"ping"}\n').encode("utf-8")
    proc = subprocess.run(
        [sys.executable, str(ROOT / "workbuddy_mcp_server.py")],
        input=payload, capture_output=True, timeout=30, cwd=str(ROOT), env=os.environ.copy(),
    )
    assert proc.returncode == 0
    stdout = proc.stdout.decode("utf-8", errors="strict")
    replies = [json.loads(line) for line in stdout.splitlines() if line.strip()]
    assert replies[0] == {"jsonrpc": "2.0", "id": large_id, "result": {}}
    assert replies[1] == {"jsonrpc": "2.0", "id": None,
                         "error": {"code": -32600, "message": "Invalid Request"}}
    assert replies[2] == {"jsonrpc": "2.0", "id": "after-utf8", "result": {}}


def test_t227_stdio_diagnostics_are_read_only_and_count_rejections():
    payload = (
        ']\n' + '"unterminated\n'
        + json.dumps({"jsonrpc": "2.0", "id": "diag", "method": "tools/call",
                      "params": {"name": "workbuddy_stdio_diagnostics", "arguments": {}}}) + "\n"
    )
    proc = subprocess.run(
        [sys.executable, str(ROOT / "workbuddy_mcp_server.py")],
        input=payload, capture_output=True, text=True, encoding="utf-8",
        timeout=15, cwd=str(ROOT), env=os.environ.copy(),
    )
    replies = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    assert proc.returncode == 0
    assert [item["error"]["code"] for item in replies[:2]] == [-32700, -32700]
    snapshot = json.loads(replies[2]["result"]["content"][0]["text"])
    assert snapshot == {
        "total_lines": 3, "blank_lines": 0, "unterminated_lines": 0,
        "parse_errors": 2, "oversized_lines": 0,
        "decode_replacements": 0, "consecutive_parse_errors": 0, "max_consecutive_parse_errors": 2,
        "invalid_requests": 0, "notifications": 0, "unknown_methods": 0, "tool_errors": 0, "input_errors": 0,
        "scope": "current_process", "automatic_actions_enabled": False,
    }


def test_t228_malformed_flood_has_one_bounded_reply_per_line_and_no_retained_payloads():
    malformed_count = 2048
    diagnostic_call = json.dumps(
        {"jsonrpc": "2.0", "id": "flood-diag", "method": "tools/call",
         "params": {"name": "workbuddy_stdio_diagnostics", "arguments": {}}},
        separators=(",", ":"),
    )
    payload = ("]\n" * malformed_count
               + '{"jsonrpc":"2.0","id":"flood-after","method":"ping"}\n'
               + diagnostic_call + "\n")
    proc = subprocess.run(
        [sys.executable, str(ROOT / "workbuddy_mcp_server.py")],
        input=payload, capture_output=True, text=True, encoding="utf-8",
        timeout=20, cwd=str(ROOT), env=os.environ.copy(),
    )
    lines = [line for line in proc.stdout.splitlines() if line.strip()]
    assert proc.returncode == 0
    assert len(lines) == malformed_count + 2
    replies = [json.loads(line) for line in lines]
    assert all(item == {"jsonrpc": "2.0", "id": None,
                        "error": {"code": -32700, "message": "Parse error"}}
               for item in replies[:malformed_count])
    assert replies[-2] == {"jsonrpc": "2.0", "id": "flood-after", "result": {}}
    snapshot = json.loads(replies[-1]["result"]["content"][0]["text"])
    assert snapshot["parse_errors"] == malformed_count
    assert snapshot["max_consecutive_parse_errors"] == malformed_count
    assert snapshot["consecutive_parse_errors"] == 0
    assert set(snapshot) == {
        "total_lines", "blank_lines", "unterminated_lines", "parse_errors", "oversized_lines", "decode_replacements",
        "consecutive_parse_errors", "max_consecutive_parse_errors",
        "invalid_requests", "notifications", "unknown_methods", "tool_errors", "input_errors",
        "scope", "automatic_actions_enabled",
    }
    assert len(proc.stdout.encode("utf-8")) <= malformed_count * 100 + 2048
    assert "protocol handler failed" not in proc.stderr



# T229–T232 — bounded process-local stdio diagnostics.

def test_t229_stdio_diagnostic_snapshots_are_consistent_during_concurrent_updates():
    import threading

    worker_count = 8
    # A deliberately short switch interval makes the read/modify/write race
    # observable when the production diagnostics lock is removed.
    iterations = 5_000
    start = threading.Barrier(worker_count + 2)
    done = threading.Event()
    read_count = [0]
    last_snapshot = [None]
    previous_switch_interval = sys.getswitchinterval()

    def writer():
        start.wait()
        for _ in range(iterations):
            server._record_stdio_line("parse_error")
            server._record_stdio_line("accepted")

    def reader():
        start.wait()
        while not done.is_set():
            snap = server._stdio_diagnostics_snapshot()
            assert snap["total_lines"] >= snap["parse_errors"] + snap["oversized_lines"]
            assert snap["max_consecutive_parse_errors"] >= snap["consecutive_parse_errors"]
            assert snap["max_consecutive_parse_errors"] <= snap["parse_errors"]
            last_snapshot[0] = snap
            read_count[0] += 1

    reader_thread = threading.Thread(target=reader)
    writers = [threading.Thread(target=writer) for _ in range(worker_count)]
    try:
        sys.setswitchinterval(1e-6)
        reader_thread.start()
        for thread in writers:
            thread.start()
        start.wait()
        for thread in writers:
            thread.join(timeout=20)
            assert not thread.is_alive()
        done.set()
        reader_thread.join(timeout=20)
        assert not reader_thread.is_alive()
    finally:
        done.set()
        sys.setswitchinterval(previous_switch_interval)
        for thread in writers:
            if thread.ident is not None:
                thread.join(timeout=2)
        if reader_thread.ident is not None:
            reader_thread.join(timeout=2)

    final = server._stdio_diagnostics_snapshot()
    assert final["total_lines"] == worker_count * iterations * 2
    assert final["parse_errors"] == worker_count * iterations
    assert final["consecutive_parse_errors"] <= final["max_consecutive_parse_errors"]
    assert read_count[0] > 0
    assert last_snapshot[0] is not None


def test_t230_stdio_diagnostic_counters_saturate_at_signed_63_bit_maximum():
    maximum = server.MAX_STDIO_DIAGNOSTIC_COUNTER
    with server.STDIO_DIAGNOSTICS_LOCK:
        server.STDIO_DIAGNOSTICS.update({
            "total_lines": maximum - 1,
            "parse_errors": maximum - 1,
            "oversized_lines": maximum - 1,
            "decode_replacements": maximum - 1,
            "consecutive_parse_errors": maximum - 1,
            "max_consecutive_parse_errors": maximum - 1,
        })
        server._saturating_increment("decode_replacements", 9)
    server._record_stdio_line("parse_error")
    snap = server._stdio_diagnostics_snapshot()
    assert snap["total_lines"] == maximum
    assert snap["parse_errors"] == maximum
    assert snap["consecutive_parse_errors"] == maximum
    assert snap["max_consecutive_parse_errors"] == maximum
    with server.STDIO_DIAGNOSTICS_LOCK:
        server._saturating_increment("oversized_lines", 10)
    assert server._stdio_diagnostics_snapshot()["oversized_lines"] == maximum
    with pytest.raises(ValueError):
        server._saturating_increment("total_lines", -1)


def test_t231_stdio_diagnostic_updates_retain_constant_memory():
    import gc
    import tracemalloc

    gc.collect()
    tracemalloc.start()
    try:
        for index in range(100_000):
            server._record_stdio_line("parse_error" if index % 2 else "accepted")
        gc.collect()
        current, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert current < 16 * 1024
    assert peak < 64 * 1024
    snapshot = server._stdio_diagnostics_snapshot()
    assert set(snapshot) == {
        "total_lines", "blank_lines", "unterminated_lines", "parse_errors", "oversized_lines", "decode_replacements",
        "consecutive_parse_errors", "max_consecutive_parse_errors",
        "invalid_requests", "notifications", "unknown_methods", "tool_errors", "input_errors",
        "scope", "automatic_actions_enabled",
    }


def test_t232_invalid_utf8_bytes_are_counted_without_silent_replacement():
    diagnostic = json.dumps({
        "jsonrpc": "2.0", "id": "encoding-diag", "method": "tools/call",
        "params": {"name": "workbuddy_stdio_diagnostics", "arguments": {}},
    }, separators=(",", ":")).encode("utf-8")
    payload = (
        b'{"jsonrpc":"2.0","id":"bad-\xff","method":"ping"}\n'
        + diagnostic + b"\n"
    )
    proc = subprocess.run(
        [sys.executable, str(ROOT / "workbuddy_mcp_server.py")],
        input=payload, capture_output=True, timeout=15, cwd=str(ROOT), env=os.environ.copy(),
    )
    assert proc.returncode == 0
    replies = [json.loads(line) for line in proc.stdout.decode("utf-8", errors="strict").splitlines() if line.strip()]
    assert replies[0]["error"]["code"] == -32700
    snapshot = json.loads(replies[1]["result"]["content"][0]["text"])
    assert snapshot["decode_replacements"] == 1
    assert snapshot["parse_errors"] == 1
    assert snapshot["total_lines"] == 2


def test_t233_t236_stdio_protocol_outcome_counters_are_observable_without_payload_retention():
    payload = "\n".join([
        json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}),
        json.dumps({"jsonrpc": "1.0", "id": 1, "method": "ping"}),
        json.dumps({"jsonrpc": "2.0", "id": 2, "method": "unknown/method"}),
        json.dumps({"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "missing_tool", "arguments": {}}}),
        json.dumps({"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "workbuddy_stdio_diagnostics", "arguments": {}}}),
        "",
    ])
    proc = subprocess.run(
        [sys.executable, str(ROOT / "workbuddy_mcp_server.py")], input=payload,
        capture_output=True, text=True, encoding="utf-8", timeout=10,
        cwd=str(ROOT), env=os.environ.copy(),
    )
    assert proc.returncode == 0
    replies = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    assert [item["id"] for item in replies] == [1, 2, 3, 4]
    assert replies[0]["error"]["code"] == -32600
    assert replies[1]["error"]["code"] == -32601
    assert replies[2]["result"]["isError"] is True
    counters = replies[3]["result"]["content"][0]["text"]
    snapshot = json.loads(counters)
    assert snapshot["invalid_requests"] == 1
    assert snapshot["notifications"] == 1
    assert snapshot["unknown_methods"] == 1
    assert snapshot["tool_errors"] == 1
    assert snapshot["automatic_actions_enabled"] is False
    assert "missing_tool" not in proc.stdout


@pytest.mark.parametrize("counter", ["invalid_requests", "notifications", "unknown_methods", "tool_errors", "input_errors"])
def test_t233_t236_protocol_outcome_counters_saturate(counter):
    with server.STDIO_DIAGNOSTICS_LOCK:
        server.STDIO_DIAGNOSTICS[counter] = server.MAX_STDIO_DIAGNOSTIC_COUNTER - 1
    server._record_stdio_event(counter)
    server._record_stdio_event(counter)
    assert server._stdio_diagnostics_snapshot()[counter] == server.MAX_STDIO_DIAGNOSTIC_COUNTER



# T237–T240 — complete newline-delimited frame accounting and EOF safety.

def test_t237_stdio_blank_physical_lines_are_counted_but_remain_silent():
    diagnostic = json.dumps({
        "jsonrpc": "2.0", "id": "blank-diag", "method": "tools/call",
        "params": {"name": "workbuddy_stdio_diagnostics", "arguments": {}},
    }, separators=(",", ":"))
    payload = "\n  \t\n" + json.dumps({"jsonrpc": "2.0", "id": "after-blanks", "method": "ping"}) + "\n" + diagnostic + "\n"
    proc = subprocess.run(
        [sys.executable, str(ROOT / "workbuddy_mcp_server.py")], input=payload,
        capture_output=True, text=True, encoding="utf-8", timeout=10,
        cwd=str(ROOT), env=os.environ.copy(),
    )
    replies = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    assert proc.returncode == 0
    assert [item["id"] for item in replies] == ["after-blanks", "blank-diag"]
    snapshot = json.loads(replies[-1]["result"]["content"][0]["text"])
    assert snapshot["total_lines"] == 4
    assert snapshot["blank_lines"] == 2
    assert snapshot["unterminated_lines"] == 0
    assert snapshot["parse_errors"] == 0


def test_t238_stdio_rejects_valid_json_without_required_newline_terminator():
    payload = json.dumps({"jsonrpc": "2.0", "id": "missing-lf", "method": "ping"})
    proc = subprocess.run(
        [sys.executable, str(ROOT / "workbuddy_mcp_server.py")], input=payload,
        capture_output=True, text=True, encoding="utf-8", timeout=10,
        cwd=str(ROOT), env=os.environ.copy(),
    )
    replies = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    assert proc.returncode == 0
    assert replies == [{
        "jsonrpc": "2.0", "id": None,
        "error": {"code": -32700, "message": "Parse error"},
    }]
    assert "protocol handler failed" not in proc.stderr


def test_t239_unterminated_frame_updates_fixed_counters_with_saturation():
    server._record_stdio_line("unterminated")
    snapshot = server._stdio_diagnostics_snapshot()
    assert snapshot["total_lines"] == 1
    assert snapshot["unterminated_lines"] == 1
    assert snapshot["parse_errors"] == 1
    assert snapshot["consecutive_parse_errors"] == 1
    assert snapshot["max_consecutive_parse_errors"] == 1

    maximum = server.MAX_STDIO_DIAGNOSTIC_COUNTER
    with server.STDIO_DIAGNOSTICS_LOCK:
        server.STDIO_DIAGNOSTICS["blank_lines"] = maximum - 1
        server.STDIO_DIAGNOSTICS["unterminated_lines"] = maximum - 1
    server._record_stdio_line("blank")
    server._record_stdio_line("unterminated")
    final = server._stdio_diagnostics_snapshot()
    assert final["blank_lines"] == maximum
    assert final["unterminated_lines"] == maximum


def test_t240_stdio_crlf_blank_and_unterminated_eof_frames_keep_wire_framing():
    ping = json.dumps({"jsonrpc": "2.0", "id": "crlf-ping", "method": "ping"}, separators=(",", ":")).encode()
    incomplete = b'{"jsonrpc":"2.0","id":"eof-no-lf","method":"ping"}'
    proc = subprocess.run(
        [sys.executable, str(ROOT / "workbuddy_mcp_server.py")],
        input=b"\r\n \t\r\n" + ping + b"\r\n" + incomplete,
        capture_output=True, timeout=10, cwd=str(ROOT), env=os.environ.copy(),
    )
    assert proc.returncode == 0
    replies = [json.loads(line) for line in proc.stdout.decode("utf-8").splitlines() if line.strip()]
    assert replies == [
        {"jsonrpc": "2.0", "id": "crlf-ping", "result": {}},
        {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}},
    ]
    assert b"protocol handler failed" not in proc.stderr


# T241–T244 — exact stdio line-size boundaries and oversized EOF accounting.

def test_t241_stdio_line_content_length_excludes_lf_and_crlf_terminators():
    assert server._stdio_line_content_length("x" * server.MAX_STDIO_LINE_CHARS + "\n") == (server.MAX_STDIO_LINE_CHARS, True)
    assert server._stdio_line_content_length("x" * server.MAX_STDIO_LINE_CHARS + "\r\n") == (server.MAX_STDIO_LINE_CHARS, True)
    assert server._stdio_line_content_length("x" * server.MAX_STDIO_LINE_CHARS) == (server.MAX_STDIO_LINE_CHARS, False)
    assert server._stdio_line_content_length("x" * (server.MAX_STDIO_LINE_CHARS + 1) + "\n") == (server.MAX_STDIO_LINE_CHARS + 1, True)


@pytest.mark.parametrize("terminator", ["\n", "\r\n"])
def test_t242_t243_stdio_accepts_exact_maximum_content_with_lf_or_crlf(terminator):
    request = json.dumps({"jsonrpc": "2.0", "id": "exact-limit", "method": "ping"}, separators=(",", ":"))
    assert len(request) < server.MAX_STDIO_LINE_CHARS
    payload = request + (" " * (server.MAX_STDIO_LINE_CHARS - len(request))) + terminator
    proc = subprocess.run(
        [sys.executable, str(ROOT / "workbuddy_mcp_server.py")],
        input=payload, capture_output=True, text=True, encoding="utf-8", timeout=20,
        cwd=str(ROOT), env=os.environ.copy(),
    )
    replies = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    assert proc.returncode == 0
    assert replies == [{"jsonrpc": "2.0", "id": "exact-limit", "result": {}}]


def test_t243_stdio_rejects_one_character_over_limit_and_recovers_after_crlf():
    request = json.dumps({"jsonrpc": "2.0", "id": "over-limit", "method": "ping"}, separators=(",", ":"))
    oversized = request + (" " * (server.MAX_STDIO_LINE_CHARS + 8 - len(request))) + "\r\n"
    following = json.dumps({"jsonrpc": "2.0", "id": "after-over-limit", "method": "ping"}) + "\n"
    proc = subprocess.run(
        [sys.executable, str(ROOT / "workbuddy_mcp_server.py")],
        input=oversized + following, capture_output=True, text=True, encoding="utf-8", timeout=20,
        cwd=str(ROOT), env=os.environ.copy(),
    )
    replies = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    assert proc.returncode == 0
    assert replies == [
        {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid Request"}},
        {"jsonrpc": "2.0", "id": "after-over-limit", "result": {}},
    ]


def test_t244_oversized_unterminated_frame_counts_both_conditions_and_resets_error_streak():
    server._record_stdio_line("parse_error")
    server._record_stdio_line("oversized_unterminated")
    snapshot = server._stdio_diagnostics_snapshot()
    assert snapshot["total_lines"] == 2
    assert snapshot["parse_errors"] == 1
    assert snapshot["oversized_lines"] == 1
    assert snapshot["unterminated_lines"] == 1
    assert snapshot["consecutive_parse_errors"] == 0
    assert snapshot["max_consecutive_parse_errors"] == 1
    maximum = server.MAX_STDIO_DIAGNOSTIC_COUNTER
    with server.STDIO_DIAGNOSTICS_LOCK:
        server.STDIO_DIAGNOSTICS["unterminated_lines"] = maximum - 1
        server.STDIO_DIAGNOSTICS["oversized_lines"] = maximum - 1
    server._record_stdio_line("oversized_unterminated")
    final = server._stdio_diagnostics_snapshot()
    assert final["unterminated_lines"] == maximum
    assert final["oversized_lines"] == maximum



def test_t243_stdio_oversized_crlf_drain_counts_one_physical_line_end_to_end():
    request = json.dumps({"jsonrpc": "2.0", "id": "over-limit", "method": "ping"}, separators=(",", ":"))
    oversized = request + (" " * (server.MAX_STDIO_LINE_CHARS + 8 - len(request))) + "\r\n"
    following = json.dumps({"jsonrpc": "2.0", "id": "after-over-limit", "method": "ping"}) + "\n"
    diagnostic = json.dumps({
        "jsonrpc": "2.0", "id": "stdio-diagnostics",
        "method": "tools/call",
        "params": {"name": "workbuddy_stdio_diagnostics", "arguments": {}},
    }) + "\n"
    # Pass raw bytes so Windows text-mode newline translation cannot turn CRLF into CRCRLF.
    proc = subprocess.run(
        [sys.executable, str(ROOT / "workbuddy_mcp_server.py")],
        input=(oversized + following + diagnostic).encode("utf-8"),
        capture_output=True, text=False, timeout=20,
        cwd=str(ROOT), env=os.environ.copy(),
    )
    replies = [
        json.loads(line)
        for line in proc.stdout.decode("utf-8").splitlines()
        if line.strip()
    ]
    assert proc.returncode == 0
    assert replies[0] == {
        "jsonrpc": "2.0", "id": None,
        "error": {"code": -32600, "message": "Invalid Request"},
    }
    assert replies[1] == {"jsonrpc": "2.0", "id": "after-over-limit", "result": {}}
    snapshot = json.loads(replies[2]["result"]["content"][0]["text"])
    assert snapshot["total_lines"] == 3
    assert snapshot["blank_lines"] == 0
    assert snapshot["oversized_lines"] == 1
    assert snapshot["unterminated_lines"] == 0
    assert snapshot["parse_errors"] == 0


def test_t244_main_classifies_oversized_eof_as_unterminated(monkeypatch):
    import io

    stdin = io.StringIO("x" * (server.MAX_STDIO_LINE_CHARS + 1))
    stdout = io.StringIO()
    stderr = io.StringIO()
    monkeypatch.setattr(server.sys, "stdin", stdin)
    monkeypatch.setattr(server.sys, "stdout", stdout)
    monkeypatch.setattr(server.sys, "stderr", stderr)

    server.main()

    snapshot = server._stdio_diagnostics_snapshot()
    assert snapshot["total_lines"] == 1
    assert snapshot["oversized_lines"] == 1
    assert snapshot["unterminated_lines"] == 1
    replies = [json.loads(line) for line in stdout.getvalue().splitlines() if line.strip()]
    assert replies == [{
        "jsonrpc": "2.0", "id": None,
        "error": {"code": -32600, "message": "Invalid Request"},
    }]


# T245–T248 — diagnostics lifecycle, snapshot isolation, input failure boundaries and bounded state.

def test_t245_stdio_diagnostics_reset_starts_a_new_process_epoch(monkeypatch):
    import io

    server._record_stdio_line("parse_error")
    server._record_stdio_event("input_errors")
    monkeypatch.setattr(server.sys, "stdin", io.StringIO(""))
    monkeypatch.setattr(server.sys, "stdout", io.StringIO())
    monkeypatch.setattr(server.sys, "stderr", io.StringIO())

    server.main()

    snapshot = server._stdio_diagnostics_snapshot()
    assert snapshot["total_lines"] == 0
    assert snapshot["parse_errors"] == 0
    assert snapshot["input_errors"] == 0
    assert snapshot["scope"] == "current_process"


def test_t246_stdio_diagnostic_snapshots_are_detached_and_schema_stable():
    server._record_stdio_line("parse_error")
    first = server._stdio_diagnostics_snapshot()
    expected_keys = set(server.STDIO_DIAGNOSTIC_COUNTERS) | {
        "scope", "automatic_actions_enabled",
    }
    assert set(first) == expected_keys
    first["parse_errors"] = -1
    first["input_errors"] = -1

    second = server._stdio_diagnostics_snapshot()
    assert second["parse_errors"] == 1
    assert second["input_errors"] == 0
    assert set(second) == expected_keys
    assert second["automatic_actions_enabled"] is False


def test_t247_stdio_initial_read_failure_is_counted_and_contained(monkeypatch):
    import io

    class BrokenInput:
        def reconfigure(self, **_kwargs):
            pass

        def readline(self, _limit):
            raise OSError("sensitive stream detail must not be logged")

    stdout = io.StringIO()
    stderr = io.StringIO()
    monkeypatch.setattr(server.sys, "stdin", BrokenInput())
    monkeypatch.setattr(server.sys, "stdout", stdout)
    monkeypatch.setattr(server.sys, "stderr", stderr)

    server.main()

    snapshot = server._stdio_diagnostics_snapshot()
    assert snapshot["input_errors"] == 1
    assert snapshot["total_lines"] == 0
    assert stdout.getvalue() == ""
    assert "OSError" in stderr.getvalue()
    assert "sensitive stream detail" not in stderr.getvalue()


def test_t247_stdio_oversized_drain_read_failure_counts_unterminated_once(monkeypatch):
    import io

    class BrokenAfterOversizedChunk:
        def __init__(self):
            self.calls = 0

        def reconfigure(self, **_kwargs):
            pass

        def readline(self, _limit):
            self.calls += 1
            if self.calls == 1:
                return "x" * (server.MAX_STDIO_LINE_CHARS + 2)
            raise OSError("private read failure")

    stdout = io.StringIO()
    stderr = io.StringIO()
    monkeypatch.setattr(server.sys, "stdin", BrokenAfterOversizedChunk())
    monkeypatch.setattr(server.sys, "stdout", stdout)
    monkeypatch.setattr(server.sys, "stderr", stderr)

    server.main()

    snapshot = server._stdio_diagnostics_snapshot()
    replies = [json.loads(line) for line in stdout.getvalue().splitlines() if line.strip()]
    assert snapshot["input_errors"] == 1
    assert snapshot["total_lines"] == 1
    assert snapshot["oversized_lines"] == 1
    assert snapshot["unterminated_lines"] == 1
    assert len(replies) == 1
    assert replies[0]["error"]["code"] == -32600
    assert "private read failure" not in stderr.getvalue()


def test_t248_stdio_input_error_counter_memory_remains_constant():
    import gc
    import tracemalloc

    gc.collect()
    tracemalloc.start()
    try:
        for _ in range(100_000):
            server._record_stdio_event("input_errors")
        gc.collect()
        current, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()

    assert current < 16 * 1024
    assert peak < 64 * 1024
    snapshot = server._stdio_diagnostics_snapshot()
    assert snapshot["input_errors"] == 100_000
    assert set(snapshot) == set(server.STDIO_DIAGNOSTIC_COUNTERS) | {
        "scope", "automatic_actions_enabled",
    }


# T253–T256 — concurrent diagnostics snapshots, streak transitions and saturation.

def test_t253_stdio_diagnostics_snapshots_remain_consistent_during_concurrent_writes():
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    start = Event()
    stop_reader = Event()
    reader_ready = Event()
    reader_observed = Event()
    observed = []

    def writer():
        start.wait()
        for _ in range(1500):
            server._record_stdio_line("parse_error")

    def reader():
        reader_ready.set()
        start.wait()
        while not stop_reader.is_set():
            snapshot = server._stdio_diagnostics_snapshot()
            observed.append(snapshot)
            reader_observed.set()
            assert snapshot["total_lines"] == snapshot["parse_errors"]
            assert snapshot["parse_errors"] == snapshot["consecutive_parse_errors"]
            assert snapshot["consecutive_parse_errors"] == snapshot["max_consecutive_parse_errors"]

    with ThreadPoolExecutor(max_workers=9) as pool:
        reader_future = pool.submit(reader)
        assert reader_ready.wait(timeout=5)
        writers = [pool.submit(writer) for _ in range(8)]
        start.set()
        assert reader_observed.wait(timeout=5), "reader did not capture a concurrent snapshot"
        for future in writers:
            future.result()
        stop_reader.set()
        reader_future.result()

    final = server._stdio_diagnostics_snapshot()
    assert observed
    assert final["total_lines"] == 12_000
    assert final["parse_errors"] == 12_000
    assert final["consecutive_parse_errors"] == 12_000
    assert final["max_consecutive_parse_errors"] == 12_000

def test_t254_stdio_parse_error_streak_transitions_are_explicit():
    sequence = (
        ("parse_error", 1),
        ("parse_error", 2),
        ("blank", 0),
        ("parse_error", 1),
        ("accepted", 0),
        ("parse_error", 1),
        ("oversized", 0),
        ("parse_error", 1),
        ("unterminated", 2),
    )
    expected_max = 0
    for outcome, expected_streak in sequence:
        server._record_stdio_line(outcome)
        expected_max = max(expected_max, expected_streak)
        snapshot = server._stdio_diagnostics_snapshot()
        assert snapshot["consecutive_parse_errors"] == expected_streak
        assert snapshot["max_consecutive_parse_errors"] == expected_max
    final = server._stdio_diagnostics_snapshot()
    assert final["total_lines"] == len(sequence)
    assert final["parse_errors"] == 6
    assert final["blank_lines"] == 1
    assert final["oversized_lines"] == 1
    assert final["unterminated_lines"] == 1


def test_t255_stdio_event_counters_update_independently_under_concurrency():
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    names = ("invalid_requests", "notifications", "unknown_methods", "tool_errors", "input_errors")
    start = Event()

    def writer(name):
        start.wait()
        for _ in range(2000):
            server._record_stdio_event(name)

    with ThreadPoolExecutor(max_workers=len(names)) as pool:
        writers = [pool.submit(writer, name) for name in names]
        start.set()
        for future in writers:
            future.result()

    snapshot = server._stdio_diagnostics_snapshot()
    for name in names:
        assert snapshot[name] == 2000
    assert snapshot["total_lines"] == 0
    assert snapshot["parse_errors"] == 0


def test_t256_stdio_counter_saturation_is_race_safe():
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    maximum = server.MAX_STDIO_DIAGNOSTIC_COUNTER
    with server.STDIO_DIAGNOSTICS_LOCK:
        server.STDIO_DIAGNOSTICS["input_errors"] = maximum - 250
    start = Event()

    def writer():
        start.wait()
        for _ in range(1000):
            server._record_stdio_event("input_errors")

    with ThreadPoolExecutor(max_workers=8) as pool:
        writers = [pool.submit(writer) for _ in range(8)]
        start.set()
        for future in writers:
            future.result()

    snapshot = server._stdio_diagnostics_snapshot()
    assert snapshot["input_errors"] == maximum
    assert 0 <= snapshot["input_errors"] <= maximum


# T257–T260 — recovery snapshot lifecycle and connection fault isolation.

def test_t257_recovery_decision_rejects_superseded_snapshot_and_accepts_latest(monkeypatch):
    snapshots = iter(("a" * 64, "b" * 64))
    posts = []

    monkeypatch.setattr(server, "_get", lambda _path: {
        "connector_id": "workbuddy-personal",
        "diagnostics_version": 4,
        "connection_state": "offline",
        "online": False,
        "recovery_snapshot_id": next(snapshots),
        "recovery": {
            "action": "reconnect", "retry_allowed": True,
            "retry_after_seconds": 2.0, "retry_at": 1764806402.0,
            "attempts_remaining": 7, "reason": "connection_offline",
            "automatic_actions_enabled": False,
        },
        "operator_decision": None,
    })
    monkeypatch.setattr(server, "_post", lambda path, payload: posts.append((path, payload.copy())) or {
        "accepted": True,
        "connector_id": "workbuddy-personal",
        "snapshot_id": payload["snapshot_id"],
        "disposition": payload["disposition"],
        "recorded_at": "2026-12-04T00:00:00+00:00",
        "action_executed": False,
        "automatic_actions_enabled": False,
    })

    assert server.tool_recovery_diagnostics({})["isError"] is False
    assert server.tool_recovery_diagnostics({})["isError"] is False
    stale = server.call_tool("workbuddy_record_recovery_decision", {
        "snapshot_id": "a" * 64, "disposition": "acknowledged",
    })
    assert stale["isError"] is True
    assert "过期" in stale["content"][0]["text"]
    assert posts == []

    latest = server.call_tool("workbuddy_record_recovery_decision", {
        "snapshot_id": "b" * 64, "disposition": "acknowledged",
    })
    assert latest["isError"] is False
    assert len(posts) == 1
    assert posts[0][1]["snapshot_id"] == "b" * 64


def test_t258_recovery_snapshot_is_bound_to_connector_configuration(monkeypatch):
    snapshot_id = "c" * 64
    posts = []
    monkeypatch.setattr(server, "_get", lambda _path: {
        "connector_id": "workbuddy-personal",
        "diagnostics_version": 4,
        "connection_state": "offline",
        "online": False,
        "recovery_snapshot_id": snapshot_id,
        "recovery": {
            "action": "reconnect", "retry_allowed": True,
            "retry_after_seconds": 2.0, "retry_at": 1764806402.0,
            "attempts_remaining": 7, "reason": "connection_offline",
            "automatic_actions_enabled": False,
        },
        "operator_decision": None,
    })
    monkeypatch.setattr(server, "_post", lambda path, payload: posts.append((path, payload.copy())) or {
        "accepted": True, "connector_id": payload["connector_id"],
        "snapshot_id": payload["snapshot_id"], "disposition": payload["disposition"],
        "recorded_at": "2026-12-04T00:00:00+00:00",
        "action_executed": False, "automatic_actions_enabled": False,
    })

    assert server.tool_recovery_diagnostics({})["isError"] is False
    monkeypatch.setenv("A2A_WORKBUDDY_CONNECTOR_TOKEN", "z" * 48)
    stale = server.call_tool("workbuddy_record_recovery_decision", {
        "snapshot_id": snapshot_id, "disposition": "deferred",
    })
    assert stale["isError"] is True
    assert posts == []

    assert server.tool_recovery_diagnostics({})["isError"] is False
    fresh = server.call_tool("workbuddy_record_recovery_decision", {
        "snapshot_id": snapshot_id, "disposition": "deferred",
    })
    assert fresh["isError"] is False
    assert len(posts) == 1
    assert posts[0][1]["connector_id"] == "workbuddy-personal"


def test_t259_failed_recovery_receipt_consumes_snapshot_without_implicit_retry(monkeypatch):
    snapshot_id = "d" * 64
    diagnostics_reads = []
    posts = []

    def fake_get(_path):
        diagnostics_reads.append(snapshot_id)
        return {
            "connector_id": "workbuddy-personal",
            "diagnostics_version": 4,
            "connection_state": "offline",
            "online": False,
            "recovery_snapshot_id": snapshot_id,
            "recovery": {
            "action": "reconnect", "retry_allowed": True,
            "retry_after_seconds": 2.0, "retry_at": 1764806402.0,
            "attempts_remaining": 7, "reason": "connection_offline",
            "automatic_actions_enabled": False,
        },
            "operator_decision": None,
        }

    def fake_post(path, payload):
        posts.append((path, payload.copy()))
        raise RuntimeError("Hub HTTP 503: synthetic transient failure")

    monkeypatch.setattr(server, "_get", fake_get)
    monkeypatch.setattr(server, "_post", fake_post)
    assert server.tool_recovery_diagnostics({})["isError"] is False

    failed = server.call_tool("workbuddy_record_recovery_decision", {
        "snapshot_id": snapshot_id, "disposition": "dismissed",
    })
    assert failed["isError"] is True
    assert len(posts) == 1
    assert server.LAST_RECOVERY_SNAPSHOT is None

    retry_without_read = server.call_tool("workbuddy_record_recovery_decision", {
        "snapshot_id": snapshot_id, "disposition": "dismissed",
    })
    assert retry_without_read["isError"] is True
    assert len(posts) == 1
    assert len(diagnostics_reads) == 1


def test_t260_recovery_snapshot_refresh_during_decision_write_is_not_lost(monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    old_id, new_id = "e" * 64, "f" * 64
    reads = iter((old_id, new_id))
    write_started = Event()
    allow_write = Event()
    posts = []

    monkeypatch.setattr(server, "_get", lambda _path: {
        "connector_id": "workbuddy-personal",
        "diagnostics_version": 4,
        "connection_state": "offline",
        "online": False,
        "recovery_snapshot_id": next(reads),
        "recovery": {
            "action": "reconnect", "retry_allowed": True,
            "retry_after_seconds": 2.0, "retry_at": 1764806402.0,
            "attempts_remaining": 7, "reason": "connection_offline",
            "automatic_actions_enabled": False,
        },
        "operator_decision": None,
    })

    def fake_post(path, payload):
        posts.append((path, payload.copy()))
        if payload["snapshot_id"] == old_id:
            write_started.set()
            assert allow_write.wait(timeout=5)
        return {
            "accepted": True,
            "connector_id": payload["connector_id"],
            "snapshot_id": payload["snapshot_id"],
            "disposition": payload["disposition"],
            "recorded_at": "2026-12-04T00:00:00+00:00",
            "action_executed": False,
            "automatic_actions_enabled": False,
        }

    monkeypatch.setattr(server, "_post", fake_post)
    assert server.tool_recovery_diagnostics({})["isError"] is False

    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(server.call_tool, "workbuddy_record_recovery_decision", {
            "snapshot_id": old_id, "disposition": "acknowledged",
        })
        assert write_started.wait(timeout=5)
        assert server.tool_recovery_diagnostics({})["isError"] is False
        allow_write.set()
        first = pending.result(timeout=5)

    assert first["isError"] is False
    second = server.call_tool("workbuddy_record_recovery_decision", {
        "snapshot_id": new_id, "disposition": "deferred",
    })
    assert second["isError"] is False
    assert [item[1]["snapshot_id"] for item in posts] == [old_id, new_id]


# T261–T264 — strict recovery decision receipt contract.

def _t261_receipt(snapshot_id="a" * 64):
    return {
        "accepted": True,
        "connector_id": "workbuddy-personal",
        "snapshot_id": snapshot_id,
        "disposition": "deferred",
        "recorded_at": "2026-12-04T00:00:00+00:00",
        "action_executed": False,
        "automatic_actions_enabled": False,
    }


def _t261_record_decision_with_receipt(monkeypatch, receipt, snapshot_id="a" * 64):
    monkeypatch.setattr(server, "_get", lambda _path: {
        "connector_id": "workbuddy-personal",
        "diagnostics_version": 4,
        "connection_state": "offline",
        "online": False,
        "recovery_snapshot_id": snapshot_id,
        "recovery": {
            "action": "reconnect", "retry_allowed": True,
            "retry_after_seconds": 2.0, "retry_at": 1764806402.0,
            "attempts_remaining": 7, "reason": "connection_offline",
            "automatic_actions_enabled": False,
        },
        "operator_decision": None,
    })
    monkeypatch.setattr(server, "_post", lambda _path, _payload: receipt)
    assert server.tool_recovery_diagnostics({})["isError"] is False
    return server.call_tool("workbuddy_record_recovery_decision", {
        "snapshot_id": snapshot_id, "disposition": "deferred",
    })


@pytest.mark.parametrize("receipt", [None, [], "accepted", 1])
def test_t261_recovery_decision_receipt_must_be_an_object(monkeypatch, receipt):
    result = _t261_record_decision_with_receipt(monkeypatch, receipt)
    assert result["isError"] is True
    assert "must be an object" in result["content"][0]["text"]


@pytest.mark.parametrize("recorded_at", [
    None,
    "not-a-timestamp",
    "2026-12-04T00:00:00",
    "2026-12-04T00:00:00Z" + "x" * 64,
])
def test_t262_recovery_decision_receipt_requires_timezone_aware_timestamp(monkeypatch, recorded_at):
    receipt = _t261_receipt()
    receipt["recorded_at"] = recorded_at
    result = _t261_record_decision_with_receipt(monkeypatch, receipt)
    assert result["isError"] is True
    assert "failed closed validation" in result["content"][0]["text"]


@pytest.mark.parametrize("mutation", ["missing", "unexpected"])
def test_t263_recovery_decision_receipt_has_exact_field_set(monkeypatch, mutation):
    receipt = _t261_receipt()
    if mutation == "missing":
        receipt.pop("recorded_at")
    else:
        receipt["debug"] = "must-not-be-forwarded"
    result = _t261_record_decision_with_receipt(monkeypatch, receipt)
    assert result["isError"] is True
    assert "schema mismatch" in result["content"][0]["text"]
    assert "must-not-be-forwarded" not in result["content"][0]["text"]


@pytest.mark.parametrize(("field", "value"), [
    ("accepted", 1),
    ("action_executed", 0),
    ("automatic_actions_enabled", None),
])
def test_t264_recovery_decision_receipt_requires_exact_boolean_flags(monkeypatch, field, value):
    receipt = _t261_receipt()
    receipt[field] = value
    result = _t261_record_decision_with_receipt(monkeypatch, receipt)
    assert result["isError"] is True
    assert "failed closed validation" in result["content"][0]["text"]


# T265–T268: strict recovery diagnostics envelope and operator decision contract.

def _t265_diagnostics(action="reconnect", state="offline", online=False):
    retry_allowed = action == "reconnect"
    delay = 2 if action == "reconnect" else (0 if action == "none" else None)
    retry_at = 1764806402.0 if action == "reconnect" else None
    reason = {
        "none": "connection_healthy",
        "reconnect": "network_unreachable",
        "heartbeat_probe": "heartbeat_late_but_within_presence_ttl",
        "operator_intervention": "retry_budget_exhausted",
    }[action]
    return {
        "connector_id": "workbuddy-personal",
        "diagnostics_version": 4,
        "connection_state": state,
        "online": online,
        "recovery_snapshot_id": "e" * 64,
        "recovery": {
            "action": action,
            "retry_allowed": retry_allowed,
            "retry_after_seconds": delay,
            "retry_at": retry_at,
            "attempts_remaining": 7,
            "reason": reason,
            "automatic_actions_enabled": False,
        },
        "operator_decision": None,
    }


def _t265_call_diagnostics(monkeypatch, payload):
    monkeypatch.setattr(server, "_post", lambda *_args: (_ for _ in ()).throw(AssertionError("diagnostics must not POST")))
    monkeypatch.setattr(server, "_get", lambda _path: payload)
    return server.call_tool("workbuddy_recovery_diagnostics", {})


@pytest.mark.parametrize("action,state,online", [
    ("none", "online", True),
    ("reconnect", "offline", False),
    ("heartbeat_probe", "degraded", False),
    ("operator_intervention", "offline", False),
])
def test_t265_recovery_diagnostics_accepts_only_documented_action_envelopes(monkeypatch, action, state, online):
    result = _t265_call_diagnostics(monkeypatch, _t265_diagnostics(action, state, online))
    assert result["isError"] is False


@pytest.mark.parametrize("field,value", [
    ("action", "execute_reconnect"),
    ("retry_allowed", 1),
    ("automatic_actions_enabled", True),
    ("attempts_remaining", True),
    ("attempts_remaining", -1),
    ("reason", "raw exception: secret"),
])
def test_t266_recovery_diagnostics_rejects_malformed_recovery_metadata(monkeypatch, field, value):
    payload = _t265_diagnostics()
    payload["recovery"][field] = value
    result = _t265_call_diagnostics(monkeypatch, payload)
    assert result["isError"] is True


@pytest.mark.parametrize("delay,retry_at", [
    (True, 1764806402.0),
    (float("nan"), 1764806402.0),
    (301, 1764806402.0),
    (2, float("inf")),
    (None, 1764806402.0),
])
def test_t267_reconnect_timing_must_be_finite_and_bounded(monkeypatch, delay, retry_at):
    payload = _t265_diagnostics()
    payload["recovery"]["retry_after_seconds"] = delay
    payload["recovery"]["retry_at"] = retry_at
    result = _t265_call_diagnostics(monkeypatch, payload)
    assert result["isError"] is True


@pytest.mark.parametrize("mutation", ["retry_flag", "retry_delay", "retry_at"])
def test_t267_recovery_action_timing_relationship_is_consistent(monkeypatch, mutation):
    payload = _t265_diagnostics("reconnect", "offline", False)
    if mutation == "retry_flag":
        payload["recovery"]["retry_allowed"] = False
    elif mutation == "retry_delay":
        payload["recovery"]["retry_after_seconds"] = None
    else:
        payload["recovery"]["retry_at"] = None
    result = _t265_call_diagnostics(monkeypatch, payload)
    assert result["isError"] is True


@pytest.mark.parametrize("mutation", ["extra", "missing", "bad_disposition", "bad_timestamp", "action_executed"])
def test_t268_operator_decision_receipt_is_strict_and_non_executing(monkeypatch, mutation):
    payload = _t265_diagnostics("none", "online", True)
    payload["operator_decision"] = {
        "disposition": "deferred",
        "recorded_at": "2026-12-04T00:00:00+00:00",
        "action_executed": False,
    }
    if mutation == "extra":
        payload["operator_decision"]["debug"] = "must-not-escape"
    elif mutation == "missing":
        payload["operator_decision"].pop("recorded_at")
    elif mutation == "bad_disposition":
        payload["operator_decision"]["disposition"] = "execute"
    elif mutation == "bad_timestamp":
        payload["operator_decision"]["recorded_at"] = "2026-12-04T00:00:00"
    else:
        payload["operator_decision"]["action_executed"] = True
    result = _t265_call_diagnostics(monkeypatch, payload)
    assert result["isError"] is True


# Mutation-driven regression tests for the five T265–T268 contract gaps found
# by independent WorkBuddy acceptance. Product validation was already correct;
# these tests ensure each invariant is directly asserted rather than rejected
# accidentally by a different validation branch.

@pytest.mark.parametrize(("state", "online"), [
    ("online", False),
    ("offline", True),
])
def test_t265_recovery_diagnostics_rejects_online_state_mismatch(monkeypatch, state, online):
    payload = _t265_diagnostics("none", state, online)
    result = _t265_call_diagnostics(monkeypatch, payload)
    assert result["isError"] is True


def test_t265_recovery_diagnostics_rejects_unknown_action_with_valid_none_timing(monkeypatch):
    payload = _t265_diagnostics("none", "online", True)
    payload["recovery"]["action"] = "unsupported_action"
    # Use timing and reason values accepted by the fallback branch too, so the
    # action allowlist itself is the only reason this payload must be rejected.
    payload["recovery"]["retry_after_seconds"] = None
    payload["recovery"]["reason"] = "unknown"
    result = _t265_call_diagnostics(monkeypatch, payload)
    assert result["isError"] is True


def test_t265_recovery_diagnostics_rejects_extra_recovery_field(monkeypatch):
    payload = _t265_diagnostics()
    payload["recovery"]["unexpected"] = "must-not-be-accepted"
    result = _t265_call_diagnostics(monkeypatch, payload)
    assert result["isError"] is True


@pytest.mark.parametrize("attempts_remaining", [-1, 9])
def test_t266_recovery_diagnostics_enforces_attempts_remaining_upper_and_lower_bounds(
    monkeypatch, attempts_remaining
):
    payload = _t265_diagnostics()
    payload["recovery"]["attempts_remaining"] = attempts_remaining
    result = _t265_call_diagnostics(monkeypatch, payload)
    assert result["isError"] is True


@pytest.mark.parametrize("mutation", ["retry_allowed", "retry_delay", "retry_at"])
def test_t267_none_action_rejects_retry_timing_fields(monkeypatch, mutation):
    payload = _t265_diagnostics("none", "online", True)
    if mutation == "retry_allowed":
        payload["recovery"]["retry_allowed"] = True
    elif mutation == "retry_delay":
        payload["recovery"]["retry_after_seconds"] = 1
    else:
        payload["recovery"]["retry_at"] = 1764806402.0
    result = _t265_call_diagnostics(monkeypatch, payload)
    assert result["isError"] is True

