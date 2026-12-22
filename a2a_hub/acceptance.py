"""Exact-head, freshness-aware acceptance evidence gate."""
from __future__ import annotations
from dataclasses import dataclass
from typing import Iterable
import re
_SHA = re.compile(r"^[0-9a-f]{40}$")

@dataclass(frozen=True)
class Evidence:
    check: str
    head_sha: str
    conclusion: str
    observed_at: int

@dataclass(frozen=True)
class GateResult:
    accepted: bool
    missing: tuple[str, ...]
    stale: tuple[str, ...]
    mismatched: tuple[str, ...]

def evaluate_evidence(expected_head: str, required_checks: Iterable[str], evidence: Iterable[Evidence], now: int, max_age_seconds: int = 3600) -> GateResult:
    if not _SHA.fullmatch(expected_head):
        raise ValueError("expected_head must be a full 40-character SHA")
    if now < 0 or max_age_seconds <= 0:
        raise ValueError("invalid evidence time bounds")
    latest: dict[str, Evidence] = {}
    for item in evidence:
        if item.check not in latest or item.observed_at > latest[item.check].observed_at:
            latest[item.check] = item
    missing, stale, mismatched = [], [], []
    for check in sorted(set(required_checks)):
        item = latest.get(check)
        if item is None or item.conclusion != "success":
            missing.append(check)
            continue
        if item.head_sha != expected_head:
            mismatched.append(check)
            continue
        age = now - item.observed_at
        if age < 0 or age > max_age_seconds:
            stale.append(check)
    return GateResult(not (missing or stale or mismatched), tuple(missing), tuple(stale), tuple(mismatched))
