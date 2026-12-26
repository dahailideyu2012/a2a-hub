# Agent capability revision persistence

`agent_capability_revisions` is an immutable tenant/Agent-scoped revision ledger. `persistAgentCapabilityRevision` inserts a new strictly increasing revision and advances `agents.capabilities_json` only when that revision remains the newest accepted snapshot. Exact revision+digest replay is idempotent; same-revision digest changes are conflicts; lower revisions are stale. Disabled or missing Agents cannot accept snapshots.

The digest is supplied by the authenticated discovery/sync layer and must be SHA-256 of the canonical capability document. This module does not authenticate the remote peer or resolve DNS. D1 `batch` makes the revision insert and current-snapshot update atomic. SQLite integration coverage enables foreign keys and exercises cross-tenant references, duplicate writes, conflicts and monotonic revisions.
