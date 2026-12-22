# T1723–T1727: lease recovery foundation

Adds a thread-safe reference lease registry with owner/token fencing, positive TTL validation, renewal only while the current lease remains live, and generation increments on expired-lease recovery. This module is not yet connected to the distributed scheduler or durable storage. Production integration must persist lease generation and compare-and-swap it transactionally so multiple Worker instances cannot acquire concurrently.

Validation: `pytest -q tests/test_task_lease.py`.