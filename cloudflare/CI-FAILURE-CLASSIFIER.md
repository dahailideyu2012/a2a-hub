# T1968–T1972 — Exact-head CI failure classifier

Classifies a GitHub Actions job against an expected commit SHA. A job is retry-eligible only when its head SHA matches exactly, status is completed, conclusion is failure or cancelled, and the configured attempt budget is not exhausted. Successful, queued, waiting, running, stale-head and unrelated conclusions are never retried. Duplicate job IDs are rejected in a batch recovery plan.

Boundary: pure classification only. This module does not query GitHub, trigger workflow retries, inspect logs, authenticate WorkBuddy or create acceptance evidence. A caller must refresh the authoritative job immediately before retry, rerun only the returned job ID, and record the new attempt and exact SHA in the evidence ledger.