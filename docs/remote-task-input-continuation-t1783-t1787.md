# Remote A2A input-required continuation checkpoint (T1783–T1787)

This pure domain helper creates and validates an execution-lease-fenced checkpoint when a remote A2A task reports `input-required`. It binds the continuation to tenant, local task, remote task and current lease token; validates the state and a 32 KiB UTF-8 input ceiling; and advances a monotonic revision for repeated checkpoints under the same lease.

It deliberately does **not** persist checkpoints, call `tasks/send`, resume remote tasks, renew leases, or integrate with the discovery registry. Callers must persist the returned checkpoint atomically under their existing execution lease fence and perform the protocol operation separately. This PR is not an end-to-end continuation integration.
