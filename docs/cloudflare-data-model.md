# Cloudflare D1 commercial core

This migration establishes the first tenant-scoped persistence contract for the commercial A2A Hub.

## Tables

- `tenants`: tenant lifecycle and plan identifier.
- `api_keys`: key metadata and SHA-256 digest only; never persist the raw API key.
- `agents`: tenant-owned Agent registrations and capability JSON.
- `messages`: tenant-scoped conversations, routing, idempotency and delivery state.
- `delivery_attempts`: append-only attempt history for retries and diagnostics.
- `usage_events`: idempotent usage facts for later quota and billing aggregation.

Every tenant-owned reference includes `tenant_id` in its foreign-key relationship. Message idempotency is unique within a tenant, not globally. The schema deliberately records usage facts but does not yet charge money or define a payment provider.

## Apply locally

```bash
npx wrangler d1 execute A2A_HUB_DB --local --file=cloudflare/migrations/0001_commercial_core.sql
```

Create the D1 database and bind it as `A2A_HUB_DB` in the deployment environment before applying remotely. Do not commit database identifiers, credentials, or production values.

## Verify

```bash
python -m pytest tests/test_cloudflare_d1_schema.py -q
```

The migration is SQLite-compatible and is also exercised with Python's in-memory SQLite engine. Cloudflare D1 remote behavior and production migration have not been exercised by this PR.
