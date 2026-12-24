# T1918–T1922 — Exact-SHA CI recovery and acceptance gate

Adds a pure recovery planner that refuses to act after HEAD drift and returns only failed/cancelled Job IDs; successful, queued, and in-progress jobs are explicitly skipped. Adds a final evidence gate requiring exact current HEAD, three successful CI checks tied to that SHA, and a WorkBuddy ACCEPT verdict tied to the same SHA with a comment ID.

Boundary: this module plans and evaluates; it does not call GitHub APIs, trigger workflows, rerun jobs, or authenticate WorkBuddy. The caller must fetch authoritative GitHub state immediately before any retry and persist evidence through the acceptance ledger. Tests cover SHA drift, job-only retries, successful-job preservation, duplicate IDs, and acceptance gating.
