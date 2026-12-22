# Trusted acceptance evidence ingestion (staging)

This is a staging intake boundary, not an ACCEPT authority and not a public API.

## Trust boundaries
- GitHub Actions events and WorkBuddy verdicts use separate HMAC secrets (minimum 32 characters). Never reuse a secret between sources.
- A trusted relay normalizes verified GitHub workflow_run webhook events and WorkBuddy's independently produced verdict into the strict envelope accepted here. The relay must verify the upstream GitHub webhook signature before signing the normalized GitHub envelope. WorkBuddy must sign only after its read-only audit is complete.
- The receiver verifies HMAC-SHA256 over timestamp + "." + rawBody, rejects timestamps outside ±300 seconds, caps UTF-8 body size at 64 KiB, validates exact schemas, and persists only after authentication.
- Event IDs are unique per source. Replays with identical payloads are idempotent; reuse with different content is rejected. Receipts are append-only.
- Every record is bound to PR number + exact head SHA + base SHA. New commits cannot inherit evidence from earlier SHAs.

## Envelope fields
GitHub Actions: eventId, source, prNumber, headSha, baseSha, issuedAt, workflow, runId, runAttempt, status. Workflow names are fixed to CI, Cloudflare JavaScript CI and PR Safety Guard. Status may be queued/in_progress/success/failure/cancelled; a later attempt is a distinct event.
WorkBuddy relay: eventId, source, prNumber, headSha, baseSha, issuedAt, verdict, commentId. Verdict is accepted/blocked/rejected. The relay must bind the comment ID and verdict to the actual WorkBuddy Issue #5 comment after verifying its author and exact SHA content.

## Acceptance rule
This PR stores source-authenticated receipts and builds an exact PR/head/base snapshot. It does not insert or mutate the final acceptance_evidence table and cannot independently declare ACCEPT. A later integration PR, based on the independently accepted #571/#572 gateway, must combine the latest three exact-head CI statuses, WorkBuddy's exact-SHA verdict, PR open/Draft/unmerged state, and evidence freshness before calling the append-only ledger helper. Missing, stale, queued, failed, cancelled, mismatched, or superseded evidence remains BLOCKED.

No route, workflow permission, merge, deploy, or production binding is added here.
