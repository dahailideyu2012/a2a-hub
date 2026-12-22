# Acceptance evidence audit reader

A bounded, read-only chronological view of the append-only acceptance evidence ledger.

- Stable composite cursor: `(checked_at, id)`.
- Optional PR-number filter; page size is limited to 1–200.
- Returns exact PR/head/base identifiers, three CI statuses, WorkBuddy status, final status and timestamps.
- Does not select or expose `details_json` or WorkBuddy comment IDs.
- One parameterized SELECT only; no acceptance decision, ledger write or external GitHub lookup.

```js
import { listAcceptanceEvidenceAudit } from "./acceptance-evidence-audit.js";
const page = await listAcceptanceEvidenceAudit(env.A2A_HUB_DB, {
  afterCheckedAt: 0, afterId: 0, limit: 50,
});
```

This is an internal library primitive and does not create an HTTP route.
