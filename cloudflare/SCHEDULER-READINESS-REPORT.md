# Scheduler readiness report

This module adds a read-only, aggregate health snapshot for the five unified scheduler lanes.

## What it reports

- Task counts by lane and lifecycle state: blocked, ready, leased, completed, failed and cancelled.
- Due-ready queue size per lane.
- Oldest due-ready task age per lane.
- Expired lease count per lane.
- Overall healthy or degraded status with explicit reason codes.

The default ready-queue age threshold is 900 seconds and may be configured from 0 to 86,400 seconds. The observation timestamp is injectable for deterministic tests.

## Safety and execution boundary

- One parameterized SELECT with aggregate projections only.
- No task keys, titles, descriptions, payloads, tenant data, lease owner or lease token are selected or returned.
- No state mutation, lease recovery, task claim, route, cron, GitHub action, merge or deployment capability is introduced.
- Invalid timestamps and thresholds are rejected before database access.
- The report is an internal library primitive; it is not exposed as an unauthenticated HTTP endpoint.

## API

    import { getAutomationSchedulerReadinessReport } from "./scheduler-readiness-report.js";

    const report = await getAutomationSchedulerReadinessReport(env.A2A_HUB_DB, {
      now: Math.floor(Date.now() / 1000),
      maxReadyAgeSeconds: 900,
    });

The function is intentionally separate from the scheduled maintenance tick. Monitoring/reporting must not mutate scheduler state.
