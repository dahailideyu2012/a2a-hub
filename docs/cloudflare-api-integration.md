# Cloudflare API integration baseline

This branch layers Agent registry and A2A task resources onto the accepted D1 transactional outbox baseline.

## Required migration order

Apply migrations in numeric order, once each:

1. `0001_commercial_core.sql` — tenant, API key, Agent, message and usage core schema
2. `0002_delivery_outbox.sql` — message delivery outbox and delivery attempts
3. `0003_a2a_tasks.sql` — tenant-scoped A2A task resources

Do not apply `0003` before the first two migrations. Test databases should enable SQLite foreign-key enforcement explicitly (`PRAGMA foreign_keys = ON`) before applying migrations. No production D1 migration is performed by this PR.

## API modules

- `agent-registry.js`: tenant-scoped Agent registration, discovery, heartbeat and disable.
- `message-api.js`: tenant-scoped message submission and outbox creation (inherited from the accepted outbox branch).
- `a2a-task-api.js`: task submission, retrieval, listing and cancellation.

All HTTP handlers expect an authenticated identity object injected by the Worker. Client-provided tenant IDs are never trusted as the source of identity. Each database read and write must include a tenant predicate or a composite tenant foreign key.

## Verification boundary

The automated JavaScript suite runs with `cd cloudflare && npm test`. CI verifies the branch head and pull-request merge tree separately. Cloudflare D1 remote execution, Queue delivery, production bindings and full Worker routing remain outside this branch and must be tested in isolated Wrangler/staging before production use.
