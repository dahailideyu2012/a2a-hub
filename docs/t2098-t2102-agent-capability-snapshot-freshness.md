# T2098–T2102 — Agent capability snapshot freshness

Adds a pure freshness evaluator for tenant/Agent-bound capability snapshots, requiring a positive safe revision, ordered observation/expiry times, non-future observation, unexpired snapshot and age within the caller's maximum.

Boundary: it does not fetch or authenticate a remote Agent, validate registry signatures, compare against an authoritative latest revision, or persist snapshots. Callers must authenticate the Agent and bind the result to a tenant-scoped registry revision before use.