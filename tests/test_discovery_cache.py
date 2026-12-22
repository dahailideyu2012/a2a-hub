import pytest
from a2a_hub.discovery import AgentCardCache, DiscoveryError, validate_agent_card

CARD = {"name": "Example", "version": "1.0", "skills": [{"id": "search"}]}

def test_cache_expires_and_returns_defensive_copies():
    now = [0.0]
    calls = []
    cache = AgentCardCache(lambda url: calls.append(url) or CARD, ttl_seconds=5, clock=lambda: now[0])
    first = cache.get("https://agent.example/card")
    first["skills"].clear()
    assert cache.get("https://agent.example/card")["skills"] == [{"id": "search"}]
    now[0] = 6
    cache.get("https://agent.example/card")
    assert len(calls) == 2

def test_invalid_card_is_not_cached():
    calls = []
    cache = AgentCardCache(lambda url: calls.append(url) or {"name": "missing-version"})
    for _ in range(2):
        with pytest.raises(DiscoveryError):
            cache.get("https://agent.example/card")
    assert len(calls) == 2

def test_rejects_non_https_discovery_url():
    with pytest.raises(DiscoveryError):
        validate_agent_card(CARD, "http://agent.example/card")
