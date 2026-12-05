from __future__ import annotations

import asyncio
import multiprocessing

import pytest

from a2a_hub.chatgpt_ingress import (
    IdempotencyConflict,
    IdempotencyPending,
    IngressLedger,
)


def _reserve_from_process(db_path, barrier, results):
    """Spawn-safe worker used to exercise independent SQLite processes."""
    try:
        barrier.wait(timeout=30)

        async def reserve():
            return await IngressLedger(db_path).reserve(
                "cross-process-key-0001", "d" * 64
            )

        state, task_id = asyncio.run(reserve())
        results.put(("ok", state, task_id))
    except IdempotencyPending:
        results.put(("pending", None, None))
    except BaseException as exc:
        results.put(("error", type(exc).__name__, str(exc)))


def test_t277_concurrent_reservations_across_ledger_instances_are_single_owner(tmp_path):
    path = tmp_path / "shared-ingress.db"
    ledgers = [IngressLedger(str(path)) for _ in range(12)]

    async def scenario():
        async def reserve(ledger):
            try:
                return await ledger.reserve("same-request-key-0001", "a" * 64)
            except Exception as exc:
                return exc

        results = await asyncio.gather(*(reserve(ledger) for ledger in ledgers))
        owners = [item for item in results if item == ("reserved", None)]
        pending = [item for item in results if isinstance(item, IdempotencyPending)]
        assert len(owners) == 1
        assert len(pending) == len(ledgers) - 1

    asyncio.run(scenario())


def test_t278_reuse_with_different_payload_fails_closed(tmp_path):
    path = tmp_path / "payload-conflict.db"
    ledgers = [IngressLedger(str(path)) for _ in range(2)]

    async def scenario():
        assert await ledgers[0].reserve("shared-key-00001", "a" * 64) == ("reserved", None)
        with pytest.raises(IdempotencyConflict):
            await ledgers[1].reserve("shared-key-00001", "b" * 64)

    asyncio.run(scenario())


def test_t279_completed_reservation_cannot_be_rebound_or_released(tmp_path):
    ledger = IngressLedger(str(tmp_path / "completed-binding.db"))

    async def scenario():
        key, digest = "completed-key-0001", "c" * 64
        await ledger.reserve(key, digest)
        await ledger.complete(key, digest, "task-original")
        with pytest.raises(IdempotencyConflict):
            await ledger.complete(key, digest, "task-substituted")
        await ledger.release(key, digest)
        assert await ledger.owns_task("task-original")
        assert not await ledger.owns_task("task-substituted")

    asyncio.run(scenario())


def test_t277_cross_process_first_use_has_one_owner_and_no_sqlite_errors(tmp_path):
    """Twelve independent processes race to initialize and reserve one fresh DB."""
    context = multiprocessing.get_context("spawn")
    path = str(tmp_path / "cross-process-first-use.db")
    worker_count = 12
    barrier = context.Barrier(worker_count)
    results = context.Queue()
    workers = [
        context.Process(target=_reserve_from_process, args=(path, barrier, results))
        for _ in range(worker_count)
    ]
    for worker in workers:
        worker.start()

    outcomes = []
    try:
        for _ in workers:
            outcomes.append(results.get(timeout=60))
    finally:
        for worker in workers:
            worker.join(timeout=60)
            if worker.is_alive():
                worker.terminate()
                worker.join(timeout=5)

    assert all(worker.exitcode == 0 for worker in workers)
    errors = [item for item in outcomes if item[0] == "error"]
    owners = [item for item in outcomes if item == ("ok", "reserved", None)]
    pending = [item for item in outcomes if item[0] == "pending"]
    assert errors == []
    assert len(owners) == 1
    assert len(pending) == worker_count - 1
