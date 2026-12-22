# Cooperative A2A task cancellation (T1672–T1674)

A task that has not entered the working state can be cancelled immediately, even if its outbox message has already been dispatched; a late queue delivery observes the terminal canceled state and is ignored. Once execution is in progress, the public cancel endpoint records `cancel_requested_at` and returns HTTP 202 with `cancel_requested`; it does not falsely claim that the remote Agent has already stopped.

The execution worker polls the tenant-scoped task row while its outbound Agent request is active. When the request marker appears, it aborts the outbound fetch through an AbortSignal, records the task as `canceled` under the current execution lease fence, and marks the outbox entry dead. If the worker disappears before acknowledging the request, the persisted marker remains available to the next lease owner.

The cancellation marker is nullable for backward compatibility. Terminal tasks remain non-cancellable. Cancellation is cooperative and depends on the remote HTTP request honoring abort; it cannot guarantee rollback of side effects already performed by a remote Agent.

Validation:
- `node --test cloudflare/a2a-task-api.test.mjs cloudflare/task-runtime.test.mjs`
- `pytest -q tests/test_cloudflare_cooperative_task_cancellation_sqlite.py`
