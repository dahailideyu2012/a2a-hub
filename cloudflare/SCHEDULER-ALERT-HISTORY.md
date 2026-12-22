# Scheduler alert history reader

Reads the append-only alert transition trail created by migration 0012.

- Stable ascending ID cursor with `limit + 1` pagination.
- Optional lane, event-type and alert-type filters use fixed allowlists and bound parameters.
- Returns lane, alert type, transition type, values and timestamp only.
- Does not return the internal alert key or task, tenant, payload or lease data.
- One SELECT only; no alert evaluation or state mutation.

```js
import { listSchedulerAlertHistory } from "./scheduler-alert-history.js";
const page = await listSchedulerAlertHistory(env.A2A_HUB_DB, {
  afterId: null, limit: 50, lane: "agent_interconnect", eventType: "opened",
});
```

This is an internal read primitive. An authenticated route can be added only after the API integration boundary is independently accepted.
