# T1698–T1702 — End-to-end and exact-head acceptance

## Runtime end-to-end coverage

`tests/test_cloudflare_task_runtime_e2e_sqlite.py` applies the complete checked-in D1 migration chain to a clean SQLite database with foreign keys enabled. It exercises tenant/Agent setup, idempotent task submission, outbox dispatch, lease claim, fenced completion, expired-lease recovery, stale-worker rejection, and cross-tenant lookup denial.

## Local exact-head gate

Run from the repository root:

```bash
python scripts/run_acceptance_gate.py --expected-head <40-character-commit-sha>
```

The runner:
1. Confirms the checked-out HEAD matches the requested SHA when supplied.
2. Runs the complete Python pytest suite.
3. Runs every Cloudflare `.test.mjs` suite with Node's test runner.
4. Creates a fresh ZIP from `git archive HEAD`, verifies CRC, SHA-256, recursive tracked-file parity, and byte-for-byte parity against `git show HEAD:path`.
5. Emits a machine-readable JSON report and exits non-zero on any local failure.

`LOCAL_PASS` is deliberately not an overall ACCEPT. Each PR still requires its own exact-head Python CI 8/8, Cloudflare JavaScript CI 1/1, PR Safety Guard 1/1, and independent WorkBuddy read-only ACCEPT. CI, archive, and WorkBuddy evidence may not be reused across PRs or SHAs. The runner has no GitHub write, merge, deployment, production credential, or production database capability.
