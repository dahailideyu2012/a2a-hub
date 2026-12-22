# Acceptance coverage summary

Read-only aggregate of the latest append-only acceptance evidence record per PR.

- Selects the latest record using `(checked_at,id)` ordering per PR.
- Groups PRs by final status, three CI statuses and WorkBuddy status.
- Counts accepted, blocked and rejected PRs separately.
- Does not expose PR comments, evidence details, task payloads or credentials.
- Uses one read-only aggregate query; no ledger writes or acceptance decisions.

This is a reporting primitive only. It does not turn a pending or failed CI result into acceptance.
