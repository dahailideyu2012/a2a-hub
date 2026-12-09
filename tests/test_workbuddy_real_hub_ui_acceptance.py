from __future__ import annotations

import io
import json
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import MagicMock, patch

import pytest

from scripts import workbuddy_real_hub_ui_acceptance as ui


def _wait_for_http_ready(url: str, timeout: float = 3.0) -> None:
    """Wait until a test HTTP server can actually handle requests, not just bind."""
    deadline = time.monotonic() + timeout
    last_error = "no response"
    while time.monotonic() < deadline:
        try:
            request = urllib.request.Request(url, method="GET")
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with opener.open(request, timeout=0.2) as response:
                if response.status in (200, 204):
                    return
                last_error = f"HTTP {response.status}"
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            last_error = type(exc).__name__
        time.sleep(0.01)
    raise AssertionError(f"test server did not become ready within {timeout:.1f}s ({last_error})")


def _new_proxy(internal_url: str):
    # Give each server its own handler subclass as well as its own state.
    # This prevents class-level handler attributes from leaking across tests.
    class IsolatedWorkBuddyProxyHandler(ui.WorkBuddyProxyHandler):
        pass

    proxy = ui.LoopbackProxy(("127.0.0.1", 0), IsolatedWorkBuddyProxyHandler)
    proxy.state = ui.ProxyState(internal_url)
    return proxy


def test_http_json_refuses_non_loopback_before_network():
    with patch.object(urllib.request, "build_opener", side_effect=AssertionError("network must not be used")):
        with pytest.raises(RuntimeError, match="loopback HTTP only"):
            ui.http_json("https://example.com/api")


def test_http_json_rejects_redirects():
    handler = ui._NoRedirect()
    request = urllib.request.Request("http://127.0.0.1/test")
    assert handler.redirect_request(request, None, 302, "Found", {}, "http://127.0.0.1/other") is None


def test_http_json_redacts_error_response_body_and_token():
    secret = "synthetic-secret-token"
    error = urllib.error.HTTPError(
        "http://127.0.0.1/test", 403, "Forbidden", {}, io.BytesIO(b"private-upstream-body")
    )
    opener = MagicMock()
    opener.open.side_effect = error
    with patch.object(urllib.request, "build_opener", return_value=opener):
        with pytest.raises(RuntimeError) as caught:
            ui.http_json("http://127.0.0.1/test", headers={"Authorization": secret})
    message = str(caught.value)
    assert "HTTP 403" in message
    assert secret not in message
    assert "private-upstream-body" not in message


def test_http_json_enforces_one_mib_response_limit():
    response = MagicMock()
    response.__enter__.return_value = response
    response.status = 200
    response.read.return_value = b"x" * (1024 * 1024 + 1)
    opener = MagicMock()
    opener.open.return_value = response
    with patch.object(urllib.request, "build_opener", return_value=opener):
        with pytest.raises(RuntimeError, match="1 MiB"):
            ui.http_json("http://127.0.0.1/test")
    response.read.assert_called_once_with(1024 * 1024 + 1)


def test_task_text_extracts_only_text_parts():
    task = {"history": [
        {"parts": [{"text": "first"}, {"data": {"secret": "not text"}}]},
        {"parts": [{"text": "second"}]},
    ]}
    assert ui.task_text(task) == "first" + chr(10) + "second"


@pytest.mark.parametrize(("path", "expected"), [
    ("/integrations/workbuddy/v1/claim", "claim"),
    ("/integrations/workbuddy/v1/tasks/abc/start", "start"),
    ("/integrations/workbuddy/v1/tasks/abc/progress", "progress"),
    ("/integrations/workbuddy/v1/tasks/abc/renew", "renew"),
    ("/integrations/workbuddy/v1/tasks/abc/result", "result"),
    ("/admin/secrets", "unknown"),
])
def test_proxy_action_classifies_only_connector_routes(path, expected):
    assert ui.proxy_action(path) == expected


def test_proxy_replaces_user_connector_token_with_synthetic_token():
    captured = {}

    class UpstreamHandler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(204)
            self.end_headers()

        def do_POST(self):
            self.rfile.read(int(self.headers.get("Content-Length", "0") or 0))
            captured["token"] = self.headers.get("X-WorkBuddy-Connector-Token")
            body = b'{"ok":true}'
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_args):
            return

    upstream = ThreadingHTTPServer(("127.0.0.1", 0), UpstreamHandler)
    proxy = _new_proxy(f"http://127.0.0.1:{upstream.server_port}")
    threads = [
        threading.Thread(target=upstream.serve_forever, daemon=True),
        threading.Thread(target=proxy.serve_forever, daemon=True),
    ]
    for thread in threads:
        thread.start()
    try:
        _wait_for_http_ready(f"http://127.0.0.1:{upstream.server_port}/__ready__")
        _wait_for_http_ready(f"http://127.0.0.1:{proxy.server_port}/__test__/health")
        request = urllib.request.Request(
            f"http://127.0.0.1:{proxy.server_port}/integrations/workbuddy/v1/claim",
            data=b"{}",
            headers={"Content-Type": "application/json",
                     "X-WorkBuddy-Connector-Token": "real-user-token-must-not-forward"},
            method="POST",
        )
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=3) as response:
            assert response.status == 200
            assert json.loads(response.read()) == {"ok": True}
        assert captured["token"] == ui.WORKBUDDY_TOKEN
        assert captured["token"] != "real-user-token-must-not-forward"
        assert proxy.state.events[0]["action"] == "claim"
    finally:
        proxy.shutdown()
        upstream.shutdown()
        proxy.server_close()
        upstream.server_close()
        for thread in threads:
            thread.join(timeout=2)


def test_copy_isolated_app_does_not_copy_env_or_runtime_data(tmp_path, monkeypatch):
    source = tmp_path / "source"
    (source / "a2a_hub").mkdir(parents=True)
    (source / "a2a_hub" / "server.py").write_text("safe", encoding="utf-8")
    (source / "web").mkdir()
    (source / "web" / "index.html").write_text("ui", encoding="utf-8")
    (source / ".env").write_text("SECRET=do-not-copy", encoding="utf-8")
    (source / "data").mkdir()
    (source / "data" / "prod.sqlite3").write_text("do-not-copy", encoding="utf-8")
    monkeypatch.setattr(ui, "ROOT", source)
    target = ui.copy_isolated_app(tmp_path / "isolated")
    assert (target / "a2a_hub" / "server.py").read_text(encoding="utf-8") == "safe"
    assert (target / "web" / "index.html").exists()
    assert not (target / ".env").exists()
    assert not (target / "data").exists()


def test_stop_process_none_is_already_stopped():
    assert ui.stop_process(None) is True


def _proxy_roundtrip(upstream_status: int, upstream_body: bytes) -> tuple[int, bytes]:
    class UpstreamHandler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(204)
            self.end_headers()

        def do_POST(self):
            self.rfile.read(int(self.headers.get("Content-Length", "0")))
            self.send_response(upstream_status)
            self.send_header("Content-Length", str(len(upstream_body)))
            self.end_headers()
            self.wfile.write(upstream_body)

        def log_message(self, *_args):
            return

    upstream = ThreadingHTTPServer(("127.0.0.1", 0), UpstreamHandler)
    proxy = _new_proxy(f"http://127.0.0.1:{upstream.server_port}")
    threads = [
        threading.Thread(target=upstream.serve_forever, daemon=True),
        threading.Thread(target=proxy.serve_forever, daemon=True),
    ]
    for thread in threads:
        thread.start()
    try:
        _wait_for_http_ready(f"http://127.0.0.1:{upstream.server_port}/__ready__")
        _wait_for_http_ready(f"http://127.0.0.1:{proxy.server_port}/__test__/health")
        request = urllib.request.Request(
            f"http://127.0.0.1:{proxy.server_port}/integrations/workbuddy/v1/claim",
            data=b"{}",
            headers={"X-WorkBuddy-Connector-Token": "synthetic-client-placeholder"},
            method="POST",
        )
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            response = opener.open(request, timeout=3)
        except urllib.error.HTTPError as exc:
            response = exc
        with response:
            return response.code if isinstance(response, urllib.error.HTTPError) else response.status, response.read()
    finally:
        proxy.shutdown()
        upstream.shutdown()
        proxy.server_close()
        upstream.server_close()
        for thread in threads:
            thread.join(timeout=2)


def test_proxy_rejects_upstream_response_over_256_kib():
    status, body = _proxy_roundtrip(200, b"x" * (256 * 1024 + 1))
    assert status == 502
    assert json.loads(body) == {"detail": "isolated Hub response exceeded the proxy limit"}


def test_proxy_redacts_upstream_http_error_body():
    private_body = b"private-upstream-stacktrace-and-secret"
    status, body = _proxy_roundtrip(500, private_body)
    assert status == 500
    assert private_body not in body
    assert json.loads(body) == {"detail": "isolated Hub returned HTTP 500"}


def test_report_readback_never_contains_task_history_or_prompt():
    task_history = "sensitive full prompt and private conversation"
    result = ui.build_readback("completed", task_history + " " + ui.TASK_MARKER + " " + ui.EXPECTED_CALCULATION)
    serialized = json.dumps(result)
    assert result == {
        "task_state": "completed",
        "marker_present": True,
        "calculation_present": True,
    }
    assert task_history not in serialized
    assert "history" not in serialized
    assert "prompt" not in serialized


def test_task_text_handles_empty_history():
    assert ui.task_text({"history": []}) == ""
    assert ui.task_text({}) == ""


@pytest.mark.parametrize(
    ("hub_stopped", "temporary_directory_cleaned", "expected"),
    [
        (True, True, True),
        (False, True, False),
        (True, False, False),
        (False, False, False),
    ],
)
def test_cleanup_failure_prevents_pass(hub_stopped, temporary_directory_cleaned, expected):
    report = {"result": "PASS"}
    passed = ui.apply_cleanup_verdict(
        report,
        hub_stopped=hub_stopped,
        temporary_directory_cleaned=temporary_directory_cleaned,
    )
    assert passed is expected
    assert report["hub_process_exited"] is hub_stopped
    if not expected:
        assert report["result"] == "FAIL"



def test_proxy_instances_do_not_share_handler_or_event_state():
    first = _new_proxy("http://127.0.0.1:10001")
    second = _new_proxy("http://127.0.0.1:10002")

    assert first.RequestHandlerClass is not second.RequestHandlerClass
    assert first.state is not second.state
    first.state.record("claim", 200)
    assert [event["action"] for event in first.state.events] == ["claim"]
    assert second.state.events == []


def test_wait_for_http_ready_retries_delayed_server_startup():
    class DelayedHandler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(204)
            self.end_headers()

        def log_message(self, *_args):
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), DelayedHandler)
    thread = threading.Thread(
        target=lambda: (time.sleep(0.15), server.serve_forever()),
        daemon=True,
    )
    thread.start()
    try:
        _wait_for_http_ready(f"http://127.0.0.1:{server.server_port}/__ready__", timeout=2)
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_wait_for_http_ready_reports_bounded_timeout():
    with pytest.raises(AssertionError, match="did not become ready within"):
        _wait_for_http_ready("http://127.0.0.1:1/__ready__", timeout=0.05)


def _proxy_roundtrip_with_errors(upstream_status: int, upstream_body: bytes):
    class UpstreamHandler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(204)
            self.end_headers()

        def do_POST(self):
            self.rfile.read(int(self.headers.get("Content-Length", "0")))
            self.send_response(upstream_status)
            self.send_header("Content-Length", str(len(upstream_body)))
            self.end_headers()
            self.wfile.write(upstream_body)

        def log_message(self, *_args):
            return

    upstream = ThreadingHTTPServer(("127.0.0.1", 0), UpstreamHandler)
    proxy = _new_proxy(f"http://127.0.0.1:{upstream.server_port}")
    threads = [
        threading.Thread(target=upstream.serve_forever, daemon=True),
        threading.Thread(target=proxy.serve_forever, daemon=True),
    ]
    for thread in threads:
        thread.start()
    try:
        _wait_for_http_ready(f"http://127.0.0.1:{upstream.server_port}/__ready__")
        _wait_for_http_ready(f"http://127.0.0.1:{proxy.server_port}/__test__/health")
        request = urllib.request.Request(
            f"http://127.0.0.1:{proxy.server_port}/integrations/workbuddy/v1/claim",
            data=b"{}",
            headers={"X-WorkBuddy-Connector-Token": "synthetic-client-placeholder"},
            method="POST",
        )
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            response = opener.open(request, timeout=3)
        except urllib.error.HTTPError as exc:
            response = exc
        with response:
            status = response.code if isinstance(response, urllib.error.HTTPError) else response.status
            return status, response.read(), list(proxy.state.errors)
    finally:
        proxy.shutdown()
        upstream.shutdown()
        proxy.server_close()
        upstream.server_close()
        for thread in threads:
            thread.join(timeout=2)


def test_proxy_http_error_classification_is_not_swapped_with_transport():
    status, body, errors = _proxy_roundtrip_with_errors(502, b"private-upstream-body")
    assert status == 502
    assert errors == ["claim:upstream_http_502"]
    assert b"private-upstream-body" not in body


def test_proxy_transport_exception_message_is_never_exposed(monkeypatch):
    import http.client

    secret = "transport-secret-must-never-escape"
    proxy = _new_proxy("http://127.0.0.1:12345")
    thread = threading.Thread(target=proxy.serve_forever, daemon=True)
    thread.start()

    class FailingOpener:
        def open(self, *_args, **_kwargs):
            raise urllib.error.URLError(secret)

    monkeypatch.setattr(
        urllib.request, "build_opener", lambda *_args, **_kwargs: FailingOpener()
    )
    connection = http.client.HTTPConnection("127.0.0.1", proxy.server_port, timeout=3)
    try:
        connection.request(
            "POST",
            "/integrations/workbuddy/v1/claim",
            body=b"{}",
            headers={
                "Content-Type": "application/json",
                "X-WorkBuddy-Connector-Token": "synthetic-client-placeholder",
            },
        )
        response = connection.getresponse()
        body = response.read()
        assert response.status == 502
        assert secret.encode() not in body
        assert proxy.state.errors == ["claim:upstream_transport_URLError"]
        assert secret not in json.dumps(proxy.state.errors)
    finally:
        connection.close()
        proxy.shutdown()
        proxy.server_close()
        thread.join(timeout=2)
