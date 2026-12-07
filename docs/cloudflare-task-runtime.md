# Cloudflare Agent task execution runtime

This increment adds a separately deployable task-handler entry point at
`cloudflare/task-handler-worker.js`. The edge Worker continues to send task
Queue messages through the `TASK_HANDLER` service binding; the handler is not
exposed as a route on the public edge Worker.

## Private service contract

The task Queue consumer sends a POST request with:

- `x-a2a-internal: task-queue`
- `x-a2a-tenant-id` and `x-a2a-task-id`, which must match the JSON body
- `x-a2a-outbox-id` for delivery correlation
- JSON body containing `tenantId`, `taskId`, `outboxId`, and the original task payload

The handler requires the internal marker and matching tenant/task identity. The
separate handler Worker must be configured with `workers_dev = false` and
reachable by the edge Worker only through a Cloudflare Service Binding. Bind the
same D1 database to it as `A2A_HUB_DB`. The repository does not invent the D1
database ID or deployed Worker service name; those are environment-specific
deployment inputs and remain unconfigured here.

## Agent execution protocol v1

The initial adapter supports only Agent records whose protocol is
`http-json`. It POSTs to the registered HTTPS endpoint with redirects disabled
and this JSON envelope:

```json
{
  "protocol": "a2a-hub.task.execute.v1",
  "taskId": "…",
  "contextId": "…",
  "task": {}
}
```

A successful Agent response must be a JSON object. If it contains a `result`
property, that value is persisted as the task result; otherwise the whole object
is persisted. Results are limited to 96 KiB. Redirects and non-JSON responses
are rejected. HTTP 408, 425, 429, 5xx and transport/time-out failures are
retryable; other HTTP errors and unsupported protocols fail the task.

## A2A JSON-RPC v0.3 adapter

Agents registered with protocol `a2a-jsonrpc-v0.3` use the official A2A
JSON-RPC 2.0 `message/send` operation. The adapter sends a user Message with
the local task payload in a text Part, uses the local task ID as both the
JSON-RPC request ID and Message ID, includes the context ID, requests blocking
behavior, and validates the JSON-RPC version and response ID. It accepts a
terminal completed Task or a direct Agent Message. Nonterminal remote Tasks
are treated as retryable and are sent again with the same message ID; remote
Agents should deduplicate repeated message IDs. Remote failed/canceled/rejected
Tasks are permanent failures. Streaming and remote `tasks/get` polling are
not implemented in this adapter yet.

The current registry schema has no per-Agent credential storage, so this
adapter is intended only for endpoints that do not require additional
authentication. Do not register authenticated A2A endpoints until credential
management and secret-safe injection are implemented.

Protocol reference: [A2A v0.3.0 specification](https://a2a-protocol.org/v0.3.0/specification/)
(HTTP JSON-RPC 2.0, `message/send`, MessageSendParams and TextPart).

## Lifecycle and delivery semantics

Migration `0007_task_execution_leases.sql` adds execution attempt counts,
lease expiry and a random fencing token. The runtime atomically claims a
`submitted` task, or reclaims a `working` task only after its lease expires.
Success and failure finalization must match the current lease token, preventing
a stale worker from overwriting a newer execution. Retryable failures return
the task to `submitted`; permanent failures transition to `failed`.

The scheduled dispatcher first recovers expired task leases, then dispatches
their existing outbox rows again. Tasks that exhaust the configured execution
attempt ceiling are marked failed and their outbox rows are dead-lettered.
Queue delivery remains at-least-once, not exactly-once. The Agent endpoint must
deduplicate using `taskId` (and may also use `outboxId`) because a worker can
crash after the remote Agent has completed work but before the D1 result write.

## Verification boundary

Node unit tests exercise the protocol envelope, endpoint policy, response size,
retry classification, task claim race, lifecycle updates and internal identity
checks. These tests do not prove live Cloudflare D1, Queue, Service Binding, or
external Agent connectivity. Staging remains NOT VERIFIED until configured and
tested in an isolated environment.
