"""Deterministic idempotency and stale-event protection for billing webhooks."""
from __future__ import annotations
from dataclasses import dataclass
from enum import Enum
from threading import RLock


class ApplyResult(str, Enum):
    APPLIED = "applied"
    DUPLICATE = "duplicate"
    STALE = "stale"


@dataclass(frozen=True)
class BillingEvent:
    event_id: str
    subscription_id: str
    provider_created_at: int
    status: str


@dataclass(frozen=True)
class SubscriptionSnapshot:
    status: str
    provider_created_at: int
    event_id: str


class BillingEventLedger:
    """In-memory reference implementation; production must persist atomically in D1/SQL."""
    def __init__(self) -> None:
        self._seen: set[str] = set()
        self._subscriptions: dict[str, SubscriptionSnapshot] = {}
        self._lock = RLock()

    def apply(self, event: BillingEvent) -> ApplyResult:
        if not event.event_id or not event.subscription_id or event.provider_created_at < 0:
            raise ValueError("event identity and non-negative provider timestamp are required")
        if event.status not in {"trialing", "active", "past_due", "canceled", "incomplete"}:
            raise ValueError("unsupported subscription status")
        with self._lock:
            if event.event_id in self._seen:
                return ApplyResult.DUPLICATE
            current = self._subscriptions.get(event.subscription_id)
            if current and (event.provider_created_at, event.event_id) <= (current.provider_created_at, current.event_id):
                self._seen.add(event.event_id)
                return ApplyResult.STALE
            self._subscriptions[event.subscription_id] = SubscriptionSnapshot(
                event.status, event.provider_created_at, event.event_id
            )
            self._seen.add(event.event_id)
            return ApplyResult.APPLIED

    def get(self, subscription_id: str) -> SubscriptionSnapshot | None:
        with self._lock:
            return self._subscriptions.get(subscription_id)
