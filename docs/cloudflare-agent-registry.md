# Tenant Agent registry API

The registry API is tenant-scoped at every read and write. A tenant cannot enumerate, fetch, heartbeat, or disable another tenant's Agent by guessing an ID.

## Endpoints

- `GET /v1/agents?limit=50&after=<id>` — list tenant Agents.
- `POST /v1/agents` — register or refresh an Agent declaration.
- `GET /v1/agents/<id>` — fetch one Agent.
- `POST /v1/agents/<id>/heartbeat` — mark a pending/unavailable Agent active.
- `DELETE /v1/agents/<id>` — disable an Agent.
- Capability discovery is available through `discoverAgents(db, tenantId, capability)`.

All endpoints require an authenticated identity with `agents:read` or `agents:write`. Registration accepts only HTTPS endpoints without embedded credentials or local hostnames. Capabilities are limited to 16 KiB. Agent records start in `pending`; an authenticated heartbeat is required to mark them active.
