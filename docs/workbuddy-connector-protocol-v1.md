# WorkBuddy Connector Protocol v1.0

This document describes the authenticated bootstrap and liveness receipts added for
the outbound-poll WorkBuddy connector. It does not install or configure WorkBuddy
Desktop, and a successful HTTP handshake is not proof that a Desktop process is
running.

## Authentication and identity

All requests use the dedicated connector credential:

```http
X-WorkBuddy-Connector-Token: <A2A_WORKBUDDY_CONNECTOR_TOKEN>
```

Do not reuse the ChatGPT ingress token or the general Hub API token. The Hub
compares the token in constant time and separately checks the configured
`A2A_WORKBUDDY_CONNECTOR_ID`. The connector identity is configuration-bound;
clients cannot register arbitrary identities through the handshake.

The API is under `/integrations/workbuddy/v1`. Use HTTPS outside the loopback-only
acceptance sandbox.

## Handshake

`POST /handshake`

Request:

```json
{
  "connector_id": "workbuddy-personal",
  "protocol_version": "1.0",
  "client_version": "5.11.3.0",
  "capabilities": ["claim", "start", "renew", "progress", "result", "heartbeat"]
}
```

The server rejects an invalid token (401), identity mismatch (403), an unconfigured
agent allowlist (503), unsupported protocol versions or unknown fields (422).
The response includes the configured agent allowlist, negotiated capabilities,
lease duration, heartbeat interval, and server time. It never returns credentials
or lease tokens.

## Heartbeat receipt

`POST /heartbeat`

Request:

```json
{
  "connector_id": "workbuddy-personal",
  "heartbeat_id": "heartbeat-0001",
  "status": "idle",
  "current_task_id": null
}
```

Allowed status values are `idle`, `busy`, and `degraded`. The response echoes
the caller's heartbeat ID as a receipt ID and returns server time and the next
heartbeat interval. Treat the receipt as proof that this authenticated request
was accepted—not as proof of task completion or durable presence history.

## Task execution lifecycle

After handshake, the connector uses the existing endpoints:

1. `POST /claim` to claim one task and receive a fenced lease.
2. `POST /tasks/{task_id}/start` to mark execution started.
3. `POST /tasks/{task_id}/renew` to renew the lease while working.
4. `POST /tasks/{task_id}/progress` with strictly increasing sequence numbers.
5. `POST /tasks/{task_id}/result` with a stable result key and terminal state.

Every mutation must include the lease token and version returned by claim.
A stale lease is rejected. Keep lease tokens local and never include them in
logs, prompts, screenshots, or ChatGPT messages.

## Current limitation

Handshake and heartbeat update a durable, single-connector presence record as
described below; they do not launch a WorkBuddy process or prove a Desktop UI
session. Real Desktop integration still requires a supported client/connector to
call these endpoints and a separately authorized sandbox round-trip. Automated
tests use isolated temporary stores and do not claim real Desktop acceptance.


## Durable presence registry (T17)

The Hub persists the most recent authenticated handshake and heartbeat in a
separate SQLite database. Configure:

- `A2A_WORKBUDDY_PRESENCE_DB_PATH` (default: `./data/workbuddy_presence.db`)
- `A2A_WORKBUDDY_PRESENCE_TTL_SECONDS` (default: `90`, allowed: 30–3600)

The heartbeat interval remains 30 seconds. The default 90-second TTL tolerates
short network interruptions while allowing the Hub to report a connector offline
after missed heartbeats. No background worker is required: online/offline is
derived at read time from `last_seen_at`.

`GET /integrations/workbuddy/v1/presence` requires the dedicated connector token.
It returns the configured connector's online flag, effective status, client and
protocol versions, negotiated capabilities, last heartbeat receipt, last-seen
timestamp, and TTL. When the TTL expires, `online=false`, `status=offline`, and
the last known status remains available as `last_status`; an expired current task
is not exposed as active.

A heartbeat is accepted only after a successful handshake has registered the
configured connector. Presence is operational telemetry, not proof of a real
WorkBuddy Desktop UI session or task execution. The first implementation tracks
the single configured connector identity; multi-device registration and history
are out of scope.


## MCP bridge handshake and presence client (T18)

The stdio bridge in `workbuddy_mcp_server.py` now performs the authenticated
protocol handshake automatically before its first task claim. It sends the
configured connector identity (`A2A_WORKBUDDY_CONNECTOR_ID`, default
`workbuddy-personal`), protocol version 1.0, client version, and supported
capabilities. The bridge fails closed if the Hub does not accept the exact
configured identity. The successful handshake is cached for that MCP process;
restart the process to renegotiate after changing connector configuration.

Two explicit MCP tools are available:

- `workbuddy_connector_status`: handshake if needed, then issue an authenticated
  GET to `/presence`. The returned online flag is TTL-based telemetry only.
- `workbuddy_heartbeat`: handshake if needed, then send one authenticated
  heartbeat with status `idle`, `busy`, or `degraded`. This is a single
  request, not a background polling loop.

`workbuddy_claim_task` also ensures handshake before attempting a claim. The
bridge still holds lease tokens only in its process-local private map, limits
itself to one active lease, and exposes no arbitrary shell/command execution
tool. Progress and result retries remain restricted to server-defined
idempotent operations. The MCP bridge does not autonomously execute tasks:
WorkBuddy must invoke the task tools and decide how to perform authorized work.


## Cross-transport acceptance path (T19)

The end-to-end task loop joins the separate ChatGPT and WorkBuddy credentials without sharing them:

- ChatGPT submits a Pull task through the restricted ChatGPT Remote MCP `submit_task` tool.
- WorkBuddy independently authenticates with the WorkBuddy connector token, claims one allowlisted task, and holds the lease token only in its local bridge process.
- WorkBuddy explicitly starts the task, reports ordered progress, and submits a terminal result.
- ChatGPT reads the same task through its ingress-owned `get_task` / `get_task_events` tools.

The automated contract test `tests/test_chatgpt_workbuddy_loop.py` runs both MCP surfaces against one isolated Hub and temporary SQLite task/presence stores. It proves the software/API contract only; it does not launch WorkBuddy Desktop, simulate a user approval, or establish a production connection. No Hub-to-Desktop push is implied: WorkBuddy must pull and invoke each lifecycle tool.


## Connector request rate limit (T31)

The Hub applies a sliding-window request budget to every authenticated WorkBuddy
connector endpoint (claim/start/renew/progress/result, callback status/retry,
handshake/heartbeat/presence). Configure `A2A_WORKBUDDY_CONNECTOR_RATE_LIMIT`
(default `60`, allowed `1`–`600`) as requests per 60 seconds for the configured
connector identity. Authentication is checked before consuming the budget; a
missing or invalid token therefore does not consume an authenticated request slot.
Requests over budget return HTTP `429` before opening task, presence, or callback
storage for that endpoint.

The current limiter is in-process memory, reuses the Hub's sliding-window
implementation, and is intentionally **not shared between worker processes**.
With `N` Uvicorn workers the effective aggregate allowance may reach `N × limit`.
Use a single worker for a strict aggregate budget; shared atomic rate limiting is
reserved for T33. The current single configured connector identity means this is
one connector bucket, not a multi-device/token registry.


## Structured security audit (T31)

The connector emits one-line JSON audit records to the dedicated Python logger
`a2a_hub.audit.workbuddy` at INFO level. Events cover the authenticated connector routes:
claim, start, renew, progress, result, handshake, heartbeat, presence, callback
status/retry, connection-error reporting, reconnect-attempt reporting, and recovery-decision receipts. HTTP failures are recorded with their status and a
fixed reason code; the original exception text and response body are not logged.

The record uses a closed field set: event, outcome, configured connector ID,
HTTP status, an eight-hex-character SHA-256 token fingerprint (or `-` when no
token was supplied), duration in milliseconds, and an optional fixed reason
code. The raw token, lease token, task prompt, progress message, result output,
request/response bodies, and arbitrary exception text are never audit fields.
The logger uses its own namespace and does not configure or attach handlers to
the root logger. Audit records are telemetry, not task events, and are never
published to the Hub event bus.


## Cancellation polling contract (T32)

A successful authenticated `POST /heartbeat` now includes `cancel_requested`
(boolean) and `cancel_reason` (currently `task_cancelled_by_caller` or null).
When the connector reports its `current_task_id`, the Hub checks the durable
task row and returns a cancellation signal only when all three conditions hold:
the task is in terminal `canceled` state, it is a pull-mode task, and its
persisted connector assignment matches the server-configured connector identity.
A missing task, a task assigned to another connector, or a non-canceled task
returns false. The request body cannot choose the connector identity.

WorkBuddy should inspect this field on each heartbeat while executing a task,
stop local execution cooperatively when it becomes true, and submit no further
progress/result for that canceled task. This is a polling signal, not an
out-of-band interrupt: detection latency is bounded by the heartbeat interval
(30 seconds by default). Lease fencing remains the final server-side protection.
The endpoint remains backward-compatible because the response only adds fields.


## Cooperative cancellation checkpoints (T32-B)

The stdio MCP bridge exposes `workbuddy_check_task_cancellation(task_id)` for a
task already leased by the current MCP process. It sends one authenticated
`busy` heartbeat carrying that task ID and validates the Hub response identity,
task ID, acceptance flag, and boolean `cancel_requested` field.

- If `cancel_requested=false`, the local lease remains available and execution
  may continue.
- If `cancel_requested=true`, the bridge returns `should_stop=true` and
  immediately discards its local lease. Subsequent progress/result tool calls
  from that MCP process are blocked because the private lease is no longer held.
- If the Hub response is missing or malformed, the check fails closed and does
  not discard the lease; the caller must not interpret the error as a negative
  cancellation signal.

WorkBuddy should call this tool between meaningful steps of a long-running task
and immediately stop its own work when `should_stop=true`. This is cooperative
checkpointing only: it does not interrupt a running shell/process, does not
create a background polling loop, and does not replace server-side lease fencing.
The existing `workbuddy_heartbeat` remains available for ordinary liveness
updates; the dedicated tool additionally requires a locally held task lease and
provides a clear stop decision to the model.



## Operator-in-the-loop recovery decisions (T106–T112)

The authenticated `GET /integrations/workbuddy/v1/diagnostics` response is
version 4 and adds:

- `recovery_snapshot_id`: a stable 64-character SHA-256 identifier for the
  current redacted recovery snapshot;
- `operator_decision`: the most recent decision for that exact snapshot, or
  null when no current decision exists.

The MCP bridge exposes two task-free tools:

- `workbuddy_recovery_diagnostics` reads diagnostics without performing a
  handshake. This is deliberate: a successful handshake clears previous error
  and retry history, so a diagnostics read must not silently reset the state
  being inspected.
- `workbuddy_record_recovery_decision` records one of `acknowledged`,
  `deferred`, or `dismissed` for a supplied snapshot ID. Invoke it only after
  the user/operator has explicitly chosen a disposition.

The REST request is `POST /integrations/workbuddy/v1/recovery/decision`:

```json
{
  "connector_id": "workbuddy-personal",
  "snapshot_id": "<64-character recovery_snapshot_id>",
  "disposition": "deferred"
}
```

The endpoint uses the dedicated connector token, verifies the configured
connector identity, rejects unknown fields, and applies the existing connector
rate limit. The Hub uses a monotonic recovery revision and an atomic SQLite
compare-and-set. If the connection state changes after diagnostics was read,
the request returns HTTP 409 and the caller must fetch a fresh snapshot. An
exact retry of the same disposition is idempotent; a different disposition for
the same snapshot conflicts.

A decision receipt is an audit record only. `acknowledged` does not mean a
reconnect or heartbeat probe was executed, and `deferred`/`dismissed` do not
change the recovery policy. The response always sets
`action_executed=false` and `automatic_actions_enabled=false`. No automatic
network action, task claim, task execution, or background worker is added.
Diagnostics and decision tools do not expose lease tokens, connector tokens,
raw exception text, task prompts, or result payloads.


## T201–T204 — negotiated connection receipt hardening

The MCP bridge validates optional negotiated handshake metadata before caching
readiness. When supplied, the protocol/client version must match the request;
receipt IDs must be bounded safe strings; supported protocol versions must
include the negotiated version; the Agent allowlist and capability lists must
be unique, typed, and bounded; timing values must remain within the Hub's
documented ranges; and server time must be timezone-aware ISO-8601.

Presence snapshots are checked for the configured connector identity, boolean
online state, supported status values, safe current task IDs, timezone-aware
timestamps, bounded TTL/age metadata, and a unique string capability list.
An offline snapshot remains a valid status response; it is not a successful
connection check.

Heartbeat receipts validate optional sequence, server time, next-heartbeat
interval, and presence TTL metadata before the bridge accepts the receipt.
Malformed server metadata fails closed without exposing the raw response.

The explicit connection-check tool retains its task-free sequence:
handshake, presence read, one idle heartbeat, and final presence read. It does
not claim a task, execute work, or mutate locally held task leases. These
checks validate protocol metadata only; they do not prove a WorkBuddy Desktop
UI session or a production connection. Real Desktop verification remains
separately authorized and operator-driven.


## T205–T208 — connector session isolation and stdio protocol hardening

- **T205:** Authentication/protocol HTTP rejections invalidate cached handshake readiness across connector GET/POST operations (401, 403, 426; heartbeat 409). Ordinary task lease conflicts and transient server failures do not invalidate unrelated session readiness. Handshake failures do not recursively invalidate while the handshake lock is held.
- **T206:** A locally held lease is bound to the Hub URL, connector identity, and one-way token fingerprint that created it. If configuration changes, stale local lease material is discarded before it can be sent to the new endpoint. A claim response racing with a configuration change is not registered locally; its remote lease is allowed to expire.
- **T207:** Presence age metadata accepts only finite, non-negative numeric values representable within the safe integer range. Oversized integers and non-finite values fail closed with the same stable metadata error rather than leaking conversion exceptions.
- **T208:** JSON-RPC stdio requests require JSON-RPC 2.0, valid request IDs, object params, and correctly typed tools/call name/arguments. Invalid requests/params receive standard -32600/-32602 errors before tool dispatch; notifications remain silent.
- These checks validate local connector protocol boundaries with stubbed HTTP only. They do not establish a real WorkBuddy Desktop session or production connectivity.


## T209–T212 — bounded and unambiguous MCP stdio JSON-RPC input

- **T209:** Request IDs are restricted to non-null strings or integers. Boolean, fractional,
  null, array, and object IDs are rejected as invalid requests before dispatch.
- **T210:** The JSON decoder rejects duplicate object keys at every nesting depth. Ambiguous
  messages return a JSON-RPC parse error instead of silently applying last-key-wins behavior.
- **T211:** Malformed JSON returns -32700 Parse error; valid JSON with a non-object top-level
  value returns -32600 Invalid Request. The process continues to handle subsequent lines.
- **T212:** Each stdio input line is limited to 1,048,576 characters. Oversized lines are
  drained through their newline, rejected without parsing, and do not desynchronize the next
  request. This is a per-line bound, not a total-session quota.
- These are local protocol-boundary checks. They use no network, do not claim tasks, and do not
  establish real WorkBuddy Desktop connectivity.

## Strict stdio JSON parser hardening (T213–T216)

- **T213:** Reject non-standard `NaN` / `Infinity` constants and exponent-form numbers that overflow to infinity. A malformed line returns JSON-RPC `-32700 Parse error`; the next line remains processable.
- **T214:** Contain parser recursion exhaustion as a per-line parse error. Deeply nested input must not terminate the stdio process or prevent a following valid request.
- **T215:** Bound JSON integer tokens to 128 decimal digits before integer conversion. Oversized numeric tokens are rejected as parse errors; ordinary protocol integers remain supported.
- **T216:** Reject unpaired UTF-16 surrogate code points in decoded JSON string values and object keys. Valid Unicode scalar text remains supported.
- The checks apply at the stdio JSON parsing boundary before JSON-RPC dispatch. They do not perform network requests or claim tasks.

## Bounded stdio JSON parser complexity (T217–T220)

- **T217:** Limit JSON container nesting to 64 levels before decoding. Excessive nesting is rejected as a per-line parse error; the stdio process remains available for the next request.
- **T218:** Limit an individual raw JSON string token to 262,144 characters.
- **T219:** Limit structural JSON delimiters (container brackets/braces, commas, and colons) to 100,000 per line to bound highly fragmented documents.
- **T220:** Limit aggregate raw string-token content to 524,288 characters. The preflight scanner ignores delimiters inside quoted strings and honors escaped quotes/backslashes.
- These limits apply in addition to the 1,048,576-character line cap. Boundary and recovery tests use local stdio subprocesses only; no network or task claim is involved.


## Strict scanner structure validation and recovery (T221–T224)

- **T221:** The stdio preflight scanner tracks the expected closing delimiter for every opened JSON array/object and rejects mismatched container types before JSON decoding.
- **T222:** Unmatched closing delimiters are rejected as a per-line parse error; the scanner never allows container depth to become negative.
- **T223:** Unterminated JSON strings, dangling escapes, and unclosed containers are rejected as a per-line parse error before decoder dispatch.
- **T224:** Consecutive malformed input lines each produce one stable `-32700 Parse error`; scanner state is local to each line and a following valid ping is processed normally.
- These checks preserve the existing complexity budgets and error envelope. They do not perform network requests, claim tasks, or establish real WorkBuddy Desktop connectivity.


## T225–T228 — stdio decoder agreement, UTF-8 framing, and bounded rejection

- **T225:** The preflight scanner is checked against the strict JSON decoder over an exhaustive short structural alphabet and a valid Unicode/numeric corpus. Any scanner rejection must also be rejected by the strict decoder; the scanner remains a resource preflight, not a replacement JSON grammar parser.
- **T226:** Multibyte UTF-8 request IDs survive text-stream buffer boundaries without replacement or corruption. Oversized Unicode frames are drained as one frame and the following valid request remains synchronized.
- **T227:** A local read-only `workbuddy_stdio_diagnostics` tool exposes fixed-size process-local counters for total lines, parse errors, oversized frames, current/max consecutive parse errors. It performs no network request and explicitly reports that automatic actions are disabled.
- **T228:** A 2,048-line malformed-input flood produces exactly one fixed-size parse-error response per line, retains no request payload history, stays within a linear response-byte budget, and continues to process a valid ping.
- These counters are process-local diagnostics only; they do not trigger recovery, retry, heartbeat, or task operations and do not claim production/WorkBuddy Desktop observability.



## T229–T232 — bounded and observable stdio diagnostics

- **T229:** Diagnostic snapshots copy the fixed counter set while holding the same lock used by writers. Concurrent updates and reads must preserve counter invariants and return internally consistent snapshots.
- **T230:** Every monotonic diagnostic counter uses saturating arithmetic with a signed 63-bit maximum; counters never wrap negative or lose monotonicity after long process lifetimes.
- **T231:** Diagnostic updates retain no per-line or per-request history. A tracemalloc regression test exercises 100,000 updates and enforces a bounded peak/current allocation budget.
- **T232:** stdin uses UTF-8 `surrogateescape` so malformed input bytes remain distinguishable from a legitimate U+FFFD character. The process-local `decode_replacements` counter records the number of invalid UTF-8 bytes observed; malformed requests still fail closed and no raw input is retained.
- These counters remain process-local diagnostics only. They do not initiate network requests, retries, recovery, heartbeat, task claims, or background work, and do not represent Hub/production telemetry.


## T233–T236 — bounded stdio protocol outcome diagnostics

- **T233:** Count structurally invalid JSON-RPC request envelopes and invalid params in a fixed process-local counter; do not retain request IDs, payloads, or error text.
- **T234:** Count valid JSON-RPC notifications that are intentionally handled without a response. Notifications remain silent on the wire.
- **T235:** Count unknown JSON-RPC methods while preserving the standard `-32601 Method not found` response.
- **T236:** Count MCP tool-call failures (including unknown tool names) without changing tool error envelopes or exposing tool arguments. All four counters use the existing diagnostics lock and saturating 63-bit increment helper.
- The counters are read-only, fixed-size, process-local observability. They do not trigger network requests, retries, recovery, heartbeat, claims, or background work; subprocess tests use local synthetic protocol messages only.


## T237–T240 — complete stdio frame accounting and newline enforcement

- **T237:** Count every physical stdin line, including empty and whitespace-only lines, in the fixed-size process-local diagnostics. Blank frames increment `blank_lines`, remain silent on stdout, and reset the consecutive parse-error streak.
- **T238:** Enforce the MCP stdio newline delimiter. A final non-empty JSON value that reaches EOF without a terminating LF is rejected as one `-32700 Parse error`; it is never dispatched as a request.
- **T239:** Expose a saturating `unterminated_lines` counter and include unterminated frames in `parse_errors` and consecutive-error accounting. No frame contents or IDs are retained.
- **T240:** Cover LF/CRLF, blank frames, EOF without LF, exact response count, clean process exit, and diagnostic counter saturation in deterministic local tests.
- These changes affect only local stdio framing and diagnostics. They perform no network request, handshake, heartbeat, recovery, claim, or task operation; they do not establish real WorkBuddy Desktop connectivity.


## T241–T244 — exact stdio line-size boundaries and EOF accounting

- **T241:** Define the 1,048,576-character limit over frame content, excluding the LF or CRLF delimiter; expose a deterministic helper for boundary classification.
- **T242:** Accept a frame whose content is exactly at the limit when terminated by LF.
- **T243:** Apply the same exact content boundary to CRLF, reject one character over the limit, drain the complete oversized frame, and process the following frame without desynchronization.
- **T244:** When an oversized frame reaches EOF without LF, count it as both oversized and unterminated while incrementing the physical-line total only once; preserve saturating counters and reset the consecutive parse-error streak.
- These are local framing and process-local diagnostics changes only; no network, heartbeat, recovery, task claim, or Desktop integration is added.


## MCP stdio diagnostics contract (T245–T252)

The `workbuddy_stdio_diagnostics` MCP tool is a local, read-only snapshot of the
current stdio bridge process. It does not perform a Hub request, handshake,
heartbeat, reconnect, recovery decision, task claim, task start, progress
report, result submission, or any other task/network action. Its values are
process-local telemetry, not a durable Hub record and not evidence that a
WorkBuddy Desktop session is online.

### Counter schema and semantics

The response contains exactly these 13 counters, plus the two metadata fields
shown below. Counters are non-negative integers, saturate at
`2^63 - 1`, and are reset atomically when `main()` starts a new process epoch.

| Counter | Meaning |
|---|---|
| `total_lines` | Physical stdin lines consumed, including blank and rejected lines; an oversized unterminated final frame is counted once. |
| `blank_lines` | Empty or whitespace-only physical lines. |
| `unterminated_lines` | Non-empty final input frames without LF. |
| `parse_errors` | Stdio frames rejected by the JSON/JSON-RPC parser. |
| `oversized_lines` | Physical lines whose frame content exceeds the configured stdio line limit. |
| `decode_replacements` | Invalid UTF-8 byte sequences represented by replacement characters during input decoding. |
| `consecutive_parse_errors` | Current consecutive parser-error streak. |
| `max_consecutive_parse_errors` | Maximum parser-error streak observed in this process epoch. |
| `invalid_requests` | Invalid JSON-RPC request envelopes or invalid request parameters. |
| `notifications` | Valid JSON-RPC notifications received without a response. |
| `unknown_methods` | Requests rejected because the JSON-RPC method is unknown. |
| `tool_errors` | MCP tool calls that return a tool-level error. |
| `input_errors` | Stdin read failures, including failures while draining an oversized frame; one failed read call increments this counter once. |

A diagnostics response has this fixed shape (counter values are illustrative):

```json
{
  "total_lines": 0,
  "blank_lines": 0,
  "unterminated_lines": 0,
  "parse_errors": 0,
  "oversized_lines": 0,
  "decode_replacements": 0,
  "consecutive_parse_errors": 0,
  "max_consecutive_parse_errors": 0,
  "invalid_requests": 0,
  "notifications": 0,
  "unknown_methods": 0,
  "tool_errors": 0,
  "input_errors": 0,
  "scope": "current_process",
  "automatic_actions_enabled": false
}
```

The implementation obtains all counter values under one lock and returns a
detached snapshot; modifying a caller-owned response object cannot mutate the
live counters. The schema is fixed for this protocol version. Consumers should
treat missing or additional fields as a version/contract mismatch rather than
silently assuming a partial snapshot is complete.

### Input failure and privacy behavior

A failed stdin read is counted once and terminates the current read loop. If the
failure occurs while draining an oversized frame, the bridge still records that
physical frame as oversized and unterminated and emits at most one bounded
`Invalid Request` response before stopping. It must not retry the failed stream
read from the outer loop.

Diagnostics retain only bounded counters. Logs may include the exception type
(for example, `OSError`) but must not include exception messages, raw input,
JSON-RPC IDs, request arguments, task prompts, credentials, or response bodies.
All diagnostics reads remain local and side-effect-free.


## T253–T256 — concurrent diagnostics consistency and counter safety

- **T253:** Concurrent stdio line writers and diagnostics readers must observe an internally consistent snapshot. While the workload contains only parser errors, total_lines, parse_errors, consecutive_parse_errors, and max_consecutive_parse_errors advance together; no reader may observe a partially applied line update.
- **T254:** The consecutive parser-error streak is reset by blank, accepted, and oversized frames; parser errors (including unterminated frames) extend the streak, while the epoch maximum remains monotonic.
- **T255:** Concurrent updates to the five protocol-event counters (invalid_requests, notifications, unknown_methods, tool_errors, and input_errors) remain independent and exact; event updates do not change physical-line counters.
- **T256:** Saturating increments remain race-safe when multiple writers approach the 2^63 - 1 ceiling. The counter must never wrap, become negative, or exceed the documented maximum.
- Snapshot readers and all diagnostic writers share the diagnostics lock. These guarantees cover only in-process synchronization and bounded counters; they do not add persistence, cross-process aggregation, network telemetry, automatic recovery, or WorkBuddy Desktop connectivity.


## T257–T260 — recovery decision lifecycle and race safety

- **T257:** A later diagnostics read supersedes the earlier recovery snapshot. A decision submitted against the superseded ID is rejected locally; only the latest snapshot can be acknowledged, deferred, or dismissed.
- **T258:** Recovery snapshots are bound to the Hub URL, connector identity, and one-way connector-token fingerprint that were active when diagnostics was read. A configuration change requires a fresh diagnostics read before a decision can be recorded.
- **T259:** A decision write consumes its local snapshot before the network request. If the request fails or its receipt is unavailable, the bridge does not silently replay the write; the operator must read fresh diagnostics before deciding whether to retry.
- **T260:** A diagnostics refresh that completes while an earlier decision write is in flight must remain available for a subsequent decision. Completion of the earlier write must not erase the newer snapshot.
- These guarantees concern the MCP process-local snapshot and receipt workflow. Hub-side compare-and-set remains authoritative for stale snapshots; no automatic recovery action, retry loop, heartbeat, task claim, or Desktop connection is introduced.


## T261–T264 — strict recovery decision receipt contract

The MCP bridge accepts a recovery-decision response only when it is a JSON
object with the exact seven-field receipt schema: `accepted`,
`connector_id`, `snapshot_id`, `disposition`, `recorded_at`,
`action_executed`, and `automatic_actions_enabled`. Missing or additional
fields are rejected rather than silently forwarded.

- **T261:** A non-object response is rejected with a stable protocol error; it
  must not leak an implementation-level attribute/type exception.
- **T262:** `recorded_at` is mandatory and must be a timezone-aware ISO-8601
  timestamp. Naive, malformed, absent, or overlong timestamps fail closed.
- **T263:** The receipt field set is exact. Missing fields and unexpected
  extension/debug fields are rejected to prevent ambiguous or unintended data
  from being passed through the MCP tool result.
- **T264:** The acknowledgement and safety flags require exact JSON booleans:
  `accepted=true`, `action_executed=false`, and
  `automatic_actions_enabled=false`. Integer lookalikes and null values are
  not accepted.

The Hub endpoint's receipt fields are validated against the configured
connector, the submitted snapshot ID, and the operator-selected disposition.
This remains a receipt-only operation: it does not execute reconnect,
heartbeat, task claim, or task work.


## T265–T268 — strict recovery diagnostics and operator decision contract

The MCP bridge validates the complete version-4 diagnostics recovery envelope
before returning it to the caller or retaining its snapshot identifier.

- **T265:** The recovery object has an exact seven-field schema and a documented
  action enum (none, reconnect, heartbeat_probe, operator_intervention).
- **T266:** Retry flags, remaining-attempt counts, safety flags, and reason codes
  are strictly typed and bounded. Boolean values cannot masquerade as integers,
  and unrecognized reason text is rejected.
- **T267:** Retry timing must agree with the selected action. Reconnect requires
  a finite delay from 1 through 300 seconds and a finite non-negative retry
  timestamp; non-retry actions cannot carry retry timing. Healthy state reports
  zero delay and no retry timestamp.
- **T268:** A prior operator decision, when present, must contain exactly
  disposition, timezone-aware recorded_at, and action_executed=false.
  Extra fields, malformed timestamps, unknown dispositions, and any indication
  that an action executed are rejected.

The root online flag must agree with the connection state. These checks remain
read-only: diagnostics performs one GET, never sends a handshake or heartbeat,
never claims a task, and never executes the suggested recovery action.


## T269–T272 — recovery snapshot race and cross-instance compare-and-set

- **T269:** If the Hub recovery revision changes during all three bounded diagnostics snapshot attempts, the API returns a stable 503 response instead of exposing a mixed snapshot.
- **T270:** A state mutation between diagnostics snapshot calculation and operator-decision persistence must fail the revision compare-and-set with HTTP 409; no stale decision receipt is returned or persisted.
- **T271:** Two independent SQLite store instances concurrently recording conflicting dispositions for the same snapshot must have exactly one winner.
- **T272:** Two independent SQLite store instances concurrently replaying the same disposition for the same snapshot must return the same durable receipt timestamp.
- These tests exercise local temporary SQLite databases and mocked race windows only. They do not enable automatic recovery, background retries, real WorkBuddy Desktop connectivity, or task claims.


## T273–T276 — concurrent SQLite presence-schema migration safety

The presence store applies additive SQLite schema migrations during startup.
When multiple Hub workers start against the same legacy database, they can
observe a missing column at the same time. One worker may add it first, causing
the other worker's identical `ALTER TABLE ... ADD COLUMN` to report a duplicate
column error.

The migration helper tolerates a duplicate-column race only after
re-reading the schema and confirming that the requested column now exists.
During startup only, bounded retries with short exponential backoff handle
transient SQLite lock errors and the observed first-creation
"attempt to write a readonly database" race. Retries are limited to recognized
transient lock/read-only messages; permission, disk I/O, syntax, and other
unrelated SQLite failures propagate unchanged. Exhausting the retry budget
also propagates the original error.

- **T273:** Concurrent initialization against a new empty presence database.
- **T274:** Concurrent upgrade of legacy presence/event tables, preserving
  existing heartbeat and error state.
- **T275:** Repeated startup is idempotent and does not reset durable state or
  duplicate schema columns.
- **T276:** A verified duplicate-column race is tolerated, while unrelated
  SQLite operational errors remain visible.

These checks use temporary local SQLite databases only. They do not access
production data, credentials, WorkBuddy Desktop, Connector endpoints, or tasks.
