from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
DOC = ROOT / "docs" / "workbuddy-connector-protocol-v1.md"


def test_stdio_diagnostics_docs_define_all_counter_fields():
    text = DOC.read_text(encoding="utf-8")
    section = text.split("## MCP stdio diagnostics contract (T245–T252)", 1)[1]
    expected = (
        "total_lines", "blank_lines", "unterminated_lines", "parse_errors",
        "oversized_lines", "decode_replacements", "consecutive_parse_errors",
        "max_consecutive_parse_errors", "invalid_requests", "notifications",
        "unknown_methods", "tool_errors", "input_errors",
    )
    for name in expected:
        assert f"`{name}`" in section
    assert "2^63 - 1" in section


def test_stdio_diagnostics_docs_fix_snapshot_and_metadata_contract():
    text = DOC.read_text(encoding="utf-8")
    section = text.split("## MCP stdio diagnostics contract (T245–T252)", 1)[1]
    assert '"scope": "current_process"' in section
    assert '"automatic_actions_enabled": false' in section
    assert "detached snapshot" in section
    assert "fixed for this protocol version" in section


def test_stdio_diagnostics_docs_state_read_only_and_no_task_actions():
    text = DOC.read_text(encoding="utf-8")
    section = text.split("## MCP stdio diagnostics contract (T245–T252)", 1)[1]
    for phrase in (
        "read-only", "does not perform a Hub request", "task claim",
        "heartbeat", "reconnect", "side-effect-free",
    ):
        assert phrase in section


def test_stdio_diagnostics_docs_define_single_counted_input_failure_and_redaction():
    text = DOC.read_text(encoding="utf-8")
    section = text.split("## MCP stdio diagnostics contract (T245–T252)", 1)[1]
    assert "one failed read call increments this counter once" in section
    assert "must not include exception messages" in section
    assert "JSON-RPC IDs" in section
    assert "credentials" in section
    assert "at most one bounded" in section
