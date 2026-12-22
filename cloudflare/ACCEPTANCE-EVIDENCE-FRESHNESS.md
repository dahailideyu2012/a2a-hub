# Acceptance evidence freshness (T1639–T1641)

Read-only latest-per-PR evidence snapshot. Uses checked_at DESC and id DESC as a deterministic tie-break, reports the exact head/base SHAs and CI/WorkBuddy states, and labels evidence fresh/stale against a bounded caller-supplied age. No evidence is modified or deleted; append-only ledger semantics remain intact. Output capped at 100 PRs.

Validation: `node --test cloudflare/acceptance-evidence-freshness.test.mjs` and `pytest -q tests/test_acceptance_evidence_freshness_sqlite.py`.
