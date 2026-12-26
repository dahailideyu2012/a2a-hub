# T2048–T2052 — Agent capability revocation freshness

Adds a pure, fail-closed policy for deciding whether a capability snapshot remains usable when a newer revocation revision is observed. It validates tenant/agent/capability identifiers, monotonic revisions, and timestamp ordering; an observed newer revocation denies use.

Boundary: this module does not fetch or authenticate revocation feeds, persist revisions, perform atomic compare-and-swap, or revoke live sessions. Callers must authenticate the source and atomically persist the highest accepted revision per tenant/agent/capability.
