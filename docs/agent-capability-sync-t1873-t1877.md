# T1873–T1877 — Persisted remote Agent capability synchronization

This slice adds a tenant-scoped D1 persistence boundary for authoritative remote capability snapshots. The write is fenced by the agent's current revision and active status; the canonical capability list is sorted, duplicate IDs are rejected, stale revisions are ignored, and divergent content at an equal revision is reported as a conflict. Removed capability IDs are recorded in an append-only synchronization history row.

The D1 update and history insert are submitted in one `db.batch()`; the history insert is conditional on the exact resulting revision and snapshot. The migration adds remote snapshot columns to `agents` and a tenant/agent/revision-unique history table.

Boundary: this module does not fetch or authenticate remote Agent Cards, resolve DNS, or schedule polling. The caller must authenticate the remote identity and enforce outbound transport security before invoking it. Tests include a real SQLite migration/SQL probe with foreign keys enabled; production D1 remains unaccessed.
