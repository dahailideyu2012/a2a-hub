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

## Lifecycle and delivery semantics

The runtime atomically claims only `submitted` tasks by changing them to
`working`. A duplicate delivery cannot execute a task already claimed or in a
terminal state. Success transitions `working -> completed`; retryable failures
return the task to `submitted` before returning a retryable response to Queue;
permanent failures transition to `failed`.

Queue delivery remains at-least-once, not exactly-once. The Agent endpoint must
deduplicate using `taskId` (and may also use `outboxId`) because a worker can
crash after the remote Agent has completed work but before the D1 result write.
A task left in `working` by an abrupt runtime termination is not automatically
reclaimed by this increment; lease-based execution recovery is a follow-up
reliability task.

## Verification boundary

Node unit tests exercise the protocol envelope, endpoint policy, response size,
retry classification, task claim race, lifecycle updates and internal identity
checks. These tests do not prove live Cloudflare D1, Queue, Service Binding, or
external Agent connectivity. Staging remains NOT VERIFIED until configured and
tested in an isolated environment.
