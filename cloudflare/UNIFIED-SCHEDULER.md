# Unified five-lane scheduler

## Deployment boundary

The scheduler control plane lives in the Cloudflare Worker + the existing A2A Hub D1 database. The existing one-minute Worker Cron Trigger performs maintenance; GitHub Actions remains the source of exact-commit CI evidence; WorkBuddy remains an independent, read-only acceptance operator. No new always-on server is required.

This first slice installs the D1 task ledger and a lease-safe state machine. Migration 0011 seeds one evidence-based gap-inventory task for each of the five lanes so the first coordinated batch can map the remaining work without duplicating completed modules. It deliberately does not connect to GitHub write APIs, WorkBuddy desktop controls, merge actions, or production deployment. A task runner can claim work through the exported scheduler API in a later separately reviewed slice. Until then, tasks remain in the D1 ready/blocked queue and no code is executed by the cron tick.

## Five parallel lanes

| Lane | Scope | Examples |
|---|---|---|
| agent_interconnect | A2A protocol and Agent connectivity | discovery, task lifecycle, remote polling, callbacks |
| security_permissions | Commercial security | API-key lifecycle, tenant boundaries, scopes, audit |
| billing_operations | Commercial operations | plans, subscriptions, metering, billing interfaces |
| platform_operations | Product and operations | admin, configuration, observability, support workflows |
| quality_infrastructure | Delivery quality | CI, contract tests, migrations, release evidence, recovery |

Use stable task keys. Dependencies are explicit task keys; a dependent task becomes ready only after every dependency is completed. Priority is 0–100, higher first. Claim batches are bounded and every lease is fenced by an unpredictable token. A runner may optionally claim only one of the five fixed lanes; omitting the lane preserves global priority ordering. Lease expiry and retry timestamps are safe-integer checked before database access. Task payloads must serialize to a JSON object (not a primitive, array, or null); serialization failures and non-object `toJSON` results are rejected before database access. The serialized UTF-8 representation is capped at 16 KiB, with the byte limit checked after serialization.

## Task lifecycle

- blocked: one or more dependencies are not completed.
- ready: eligible for a runner to claim.
- leased: claimed by one runner; lease token and expiry are mandatory.
- completed: runner completed the task using the current lease token.
- failed: attempts exhausted; requires an explicit follow-up task or operator decision.
- cancelled: an operator may atomically cancel ready/blocked tasks; leased or terminal tasks are not cancelled by this primitive. Running-task cancellation requires a separate cooperative protocol.

Expired leases are safely returned to ready, or become failed after max_attempts. When any direct or transitive dependency becomes failed or cancelled, blocked descendants are marked failed with the sanitized `dependency_terminal` code instead of remaining blocked forever; the recursive walk is cycle-safe and bounded by the batch limit. Dependency failure propagation runs after lease recovery and before promoting newly unblocked work. Completion, failure, and renewal all require the current lease token and an unexpired lease; a stale runner cannot revive or finalize an expired lease. Renewal is bounded to 15–900 seconds and never shortens an existing expiry. Failures expose only a short sanitized error code; arbitrary exception text is not persisted. Duplicate task keys are idempotent and do not overwrite an existing task.

## Development and acceptance gates

1. Build a full task inventory with stable IDs, lane, dependencies, priority, and acceptance criteria.
2. Keep five lanes independent where dependencies allow; do not stack new work on an unaccepted base.
3. Every implementation batch uses a dedicated branch and Draft PR. Never write to main.
4. CI must run on the exact PR head. Python matrix must be 8/8 and Cloudflare JavaScript 1/1.
5. WorkBuddy performs source/security/archive/tree/byte/SQLite checks read-only. Missing evidence is BLOCKED, not ACCEPT.
6. A CI failure may be corrected by ChatGPT on the same feature branch; WorkBuddy never retries workflows or edits source.
7. The PR Safety Guard requires a Draft PR on an isolated feature base and uses read-only GitHub permissions. Merge and production deployment remain separate, explicit human-controlled actions; the scheduler has no permission or code path to perform them.

## Operational notes

- Migration 0011 creates the task ledger and inserts five stable, idempotent lane-inventory task keys. Apply it to a non-production D1 database first.
- tickAutomationScheduler is invoked by the existing scheduled Worker handler. It recovers expired leases, fails blocked tasks with terminal dependencies, then promotes dependency-ready work. Each maintenance step is bounded to 100 rows per tick by default.
- cancelPendingAutomationTask is an internal operator primitive limited to ready/blocked tasks; it cannot interrupt a running lease. It is not exposed as a public HTTP endpoint.
- claimReadyAutomationTasks supports optional fixed-lane isolation while preserving global claims when lane is null. claimReadyAutomationTasks, completeAutomationTask, and failAutomationTask are runner-facing primitives, not public HTTP endpoints. Do not expose them until an authenticated, scoped operator/runner interface is separately reviewed.
- The existing Worker cron schedule is already once per minute; no new cron schedule is introduced.
- `tickAutomationScheduler(db, now, limits)` accepts independent `recoveryLimit`, `terminalDependencyLimit`, and `promotionLimit` budgets (each an integer from 1 to 500). Defaults remain 100 per phase. All three budgets are validated before the first database call, so one invalid setting cannot leave a partially executed tick. Operators can tune maintenance throughput without changing claim batch limits or cron cadence.

## Aggregate scheduler health

The internal `getAutomationSchedulerHealth(db)` query returns one aggregate row per fixed lane, including pause state, total tasks, counts by lifecycle status, the oldest ready-task creation time, and the earliest active lease expiry. It uses a left join from the five seeded lane controls so an empty lane remains visible. The projection is aggregate-only: it never returns task keys, descriptions, payloads, lease tokens, owners, or error details. This is intended for a separately authenticated operator surface; it does not add a public endpoint.

## Lane pause controls

The internal `setAutomationLanePaused(db, lane, paused, { now, reason })` primitive persists a pause flag for one of the five fixed lanes. Paused lanes are excluded atomically from both lane-scoped and global claims; other lanes continue normally. Resuming a lane clears its pause reason. Reasons are bounded to 240 characters and reject control characters. `getAutomationLaneControls` returns the fixed lane-control ledger in deterministic lane order.

Migration 0012 creates and seeds the lane-control table. These primitives are internal only: no public HTTP or MCP endpoint is added, and pausing a lane does not cancel or revoke already leased tasks. Existing leases retain their current fencing and expiry behavior. Apply the additive migration to a non-production D1 database before enabling this code.
