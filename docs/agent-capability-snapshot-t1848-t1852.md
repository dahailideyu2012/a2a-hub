# Agent capability snapshot reconciliation (T1848–T1852)

Adds deterministic reconciliation for versioned remote capability snapshots. Newer snapshots replace older state, stale revisions are ignored, identical revisions are idempotent, and divergent content at the same revision is reported as a conflict. Removed capability IDs are returned explicitly.

This is a pure policy primitive. It does not fetch or authenticate Agent Cards, persist registry state, or resolve concurrent updates. Callers must verify remote identity and atomically fence the revision when persisting.
