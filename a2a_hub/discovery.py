"""Validated Agent Card discovery with bounded, injectable TTL caching."""
from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
from threading import RLock
from time import monotonic
from typing import Any, Callable, Mapping
from urllib.parse import urlsplit


class DiscoveryError(ValueError):
    """The discovered Agent Card is malformed or unsafe to cache."""


def validate_agent_card(card: Mapping[str, Any], expected_url: str) -> dict[str, Any]:
    if not isinstance(card, Mapping):
        raise DiscoveryError("Agent Card must be a JSON object")
    parsed = urlsplit(expected_url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
        raise DiscoveryError("discovery URL must be an absolute HTTPS URL")
    name = card.get("name")
    version = card.get("version")
    skills = card.get("skills", [])
    if not isinstance(name, str) or not name.strip():
        raise DiscoveryError("Agent Card name is required")
    if not isinstance(version, str) or not version.strip():
        raise DiscoveryError("Agent Card version is required")
    if not isinstance(skills, list) or any(not isinstance(item, dict) for item in skills):
        raise DiscoveryError("Agent Card skills must be a list of objects")
    for skill in skills:
        if not isinstance(skill.get("id"), str) or not skill["id"].strip():
            raise DiscoveryError("each Agent Card skill requires a non-empty id")
    normalized = deepcopy(dict(card))
    normalized["name"] = name.strip()
    normalized["version"] = version.strip()
    normalized["skills"] = deepcopy(skills)
    return normalized


@dataclass(frozen=True)
class _Entry:
    expires_at: float
    card: dict[str, Any]


class AgentCardCache:
    """Small process-local cache; callers inject fetch and clock for deterministic tests."""
    def __init__(self, fetch: Callable[[str], Mapping[str, Any]], ttl_seconds: float = 60.0,
                 clock: Callable[[], float] = monotonic) -> None:
        if not 1.0 <= ttl_seconds <= 3600.0:
            raise ValueError("ttl_seconds must be between 1 and 3600")
        self._fetch, self._ttl, self._clock = fetch, float(ttl_seconds), clock
        self._entries: dict[str, _Entry] = {}
        self._lock = RLock()

    def get(self, url: str, force_refresh: bool = False) -> dict[str, Any]:
        with self._lock:
            entry = self._entries.get(url)
            now = self._clock()
            if not force_refresh and entry and entry.expires_at > now:
                return deepcopy(entry.card)
            card = validate_agent_card(self._fetch(url), url)
            self._entries[url] = _Entry(now + self._ttl, card)
            return deepcopy(card)

    def invalidate(self, url: str) -> bool:
        with self._lock:
            return self._entries.pop(url, None) is not None
