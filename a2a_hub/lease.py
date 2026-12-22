"""Fenced task leases with explicit expiry and recovery semantics."""
from __future__ import annotations
from dataclasses import dataclass
from math import isfinite
from threading import RLock
from time import monotonic
from typing import Callable


@dataclass(frozen=True)
class Lease:
    task_id: str
    owner: str
    token: str
    expires_at: float
    generation: int


class LeaseConflict(RuntimeError):
    pass


class LeaseRegistry:
    def __init__(self, clock: Callable[[], float] = monotonic) -> None:
        self._clock = clock
        self._leases: dict[str, Lease] = {}
        self._lock = RLock()

    def acquire(self, task_id: str, owner: str, token: str, ttl: float) -> Lease:
        if not task_id or not owner or not token or not isfinite(ttl) or ttl <= 0:
            raise ValueError("task, owner, token and positive ttl are required")
        with self._lock:
            now = self._clock()
            current = self._leases.get(task_id)
            if current and current.expires_at > now:
                raise LeaseConflict("task lease is still active")
            generation = current.generation + 1 if current else 1
            lease = Lease(task_id, owner, token, now + ttl, generation)
            self._leases[task_id] = lease
            return lease

    def renew(self, task_id: str, owner: str, token: str, ttl: float) -> Lease:
        if not isfinite(ttl) or ttl <= 0:
            raise ValueError("ttl must be a finite positive number")
        with self._lock:
            now = self._clock()
            current = self._leases.get(task_id)
            if not current or current.expires_at <= now or current.owner != owner or current.token != token:
                raise LeaseConflict("lease expired or fencing credentials mismatch")
            renewed = Lease(task_id, owner, token, now + ttl, current.generation)
            self._leases[task_id] = renewed
            return renewed

    def recover(self, task_id: str, owner: str, token: str, ttl: float) -> Lease:
        return self.acquire(task_id, owner, token, ttl)

    def get(self, task_id: str) -> Lease | None:
        with self._lock:
            return self._leases.get(task_id)
