"""Bounded deterministic retry scheduling for transient task failures."""
import hashlib
import re

_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
_RETRYABLE = {"transient", "rate_limited", "worker_lost", "upstream_unavailable"}


def decide_task_retry(*, task_id, attempt, max_attempts, failure_class, now,
                      base_delay_seconds=5, max_delay_seconds=300, jitter_percent=10):
    if not isinstance(task_id, str) or not _ID.fullmatch(task_id):
        raise ValueError("task_id is invalid")
    for name, value, low, high in (
        ("attempt", attempt, 1, 1000), ("max_attempts", max_attempts, 1, 1000),
        ("now", now, 0, 2**63 - 1), ("base_delay_seconds", base_delay_seconds, 1, 3600),
        ("max_delay_seconds", max_delay_seconds, 1, 86400), ("jitter_percent", jitter_percent, 0, 25),
    ):
        if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
            raise ValueError(f"{name} is invalid")
    if max_delay_seconds < base_delay_seconds:
        raise ValueError("max_delay_seconds must be >= base_delay_seconds")
    if failure_class not in _RETRYABLE | {"permanent", "cancelled", "validation"}:
        raise ValueError("failure_class is invalid")
    if failure_class not in _RETRYABLE:
        return {"retry": False, "reason": "failure_not_retryable", "attempt": attempt, "retry_at": None, "delay_seconds": 0}
    if attempt >= max_attempts:
        return {"retry": False, "reason": "attempt_budget_exhausted", "attempt": attempt, "retry_at": None, "delay_seconds": 0}
    raw = min(max_delay_seconds, base_delay_seconds * (2 ** min(attempt - 1, 30)))
    bucket = int.from_bytes(hashlib.sha256(f"{task_id}:{attempt}".encode()).digest()[:4], "big") % 10001
    signed = bucket / 5000.0 - 1.0
    delay = max(1, min(max_delay_seconds, int(round(raw * (1 + signed * jitter_percent / 100)))))
    return {"retry": True, "reason": "transient_failure_retry_scheduled",
            "attempt": attempt + 1, "retry_at": now + delay, "delay_seconds": delay}
