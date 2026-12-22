# Acceptance evidence freshness and drift report (T1606–T1608)

`getAcceptanceEvidenceFreshness(db, options)` is a read-only report over the append-only `acceptance_evidence` ledger. It selects one latest row per PR with deterministic `(checked_at,id)` tie-breaking and caps output at 1–200 rows.

Freshness uses caller-supplied `now` and `staleAfterSeconds`. Gate status is ACCEPT only when Python, Cloudflare JS, Safety Guard and WorkBuddy are all successful/accepted; rejected evidence is REJECTED; other incomplete states are BLOCKED. Optional `expectedBaseSha` reports base drift without altering stored evidence.

The projection includes PR number, exact head/base SHAs, gate statuses, checked timestamp, age and derived classifications. It excludes `details_json`, WorkBuddy comment IDs and free-form evidence. All inputs are validated before DB access and all user values are bound. No route, migration, cron change or ledger mutation is introduced.

Verification: `node --test cloudflare/acceptance-evidence-freshness.test.mjs`; `pytest -q tests/test_acceptance_evidence_freshness_sqlite.py`. SQLite probes apply migrations 0011 and 0012 in-memory and test latest-row tie-break, base drift and minimal projection.
