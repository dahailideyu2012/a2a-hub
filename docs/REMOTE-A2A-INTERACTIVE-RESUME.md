# Remote A2A interactive continuation (T1678–T1682)

When a remote `message/send` returns an asynchronous Task, the adapter stores the remote Task ID in both execution metadata and the local Task metadata. The registry copies Task metadata into `TaskContext` on subsequent executions so the checkpoint survives the normal task persistence path.

If a continuation Task is created with metadata containing `remoteTaskId` and `continuationInput`, the adapter sends a new A2A `message/send` message containing the same remote `taskId` and context. It then continues the existing remote Task through the normal result/polling state machine. It does not create a replacement remote Task. A response that changes the remote Task ID is rejected.

Input must be non-empty UTF-8 text up to 64 KiB. The caller must retain the original context ID and the remote Task ID checkpoint. A task that needs authentication remains an explicit auth-required workflow; this change does not bypass remote authentication.

Validation:
- `pytest -q tests/test_remote_a2a_polling.py`
- Verify checkpoint persistence, same-task continuation, Task ID mismatch rejection, and repeated input-required states.
