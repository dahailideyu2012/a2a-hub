# Scheduler retry pressure report

A read-only aggregate of scheduler attempt outcomes over a bounded time window.

- Counts four persisted outcomes across the five fixed scheduler lanes.
- Reports retry-scheduled attempts, terminal failures, lease expirations and first/last timestamps.
- One parameterized SELECT against `automation_task_attempts`.
- Window is limited to 60 seconds through 7 days.
- Does not select or return task keys, tenant data, payloads, error codes, lease owners or lease tokens.
- No mutation, route, cron, task claim, retry, merge or deployment capability is introduced.
- Invalid options fail before database access.

```js
import { getAutomationRetryPressureReport } from "./scheduler-retry-pressure-report.js";
const report = await getAutomationRetryPressureReport(env.A2A_HUB_DB, {
  now: Math.floor(Date.now() / 1000),
  windowSeconds: 3600,
});
```

This is an internal library primitive; it does not change alert thresholds or scheduler execution.
