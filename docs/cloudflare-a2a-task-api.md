# A2A Task API

This module adds a tenant-scoped task resource with an A2A-inspired lifecycle. It deliberately separates task persistence from task execution: Queue consumers/Agents must advance submitted tasks through the lifecycle in a later integration increment.

## Routes

- `POST /v1/a2a/tasks` — submit a task; requires `tasks:write`.
- `GET /v1/a2a/tasks` — tenant-scoped list, optionally filtered by context and status; requires `tasks:read`.
- `GET /v1/a2a/tasks/:id` — retrieve a task; requires `tasks:read`.
- `POST /v1/a2a/tasks/:id/cancel` — cancel a non-terminal task; requires `tasks:cancel`.

Submission validates active initiator/target Agents in the same tenant, bounds task payloads to 96 KiB, and uses a tenant-scoped idempotency key. The migration adds composite tenant foreign keys and indexes. This module does not claim to execute tasks or deliver A2A streaming updates.

Run `cd cloudflare && npm test`. Apply migration 0003 only in an isolated test/staging database until separately approved.
