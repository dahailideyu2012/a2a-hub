CREATE TABLE IF NOT EXISTS agent_sync_checkpoints (
 tenant_id TEXT NOT NULL, agent_id TEXT NOT NULL, remote_cursor TEXT, remote_etag TEXT,
 remote_revision INTEGER CHECK(remote_revision IS NULL OR remote_revision>=0),
 last_success_at INTEGER, next_poll_at INTEGER NOT NULL DEFAULT 0,
 lease_token TEXT, lease_until INTEGER, consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK(consecutive_failures>=0),
 last_error_code TEXT, updated_at INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,agent_id),
 CHECK((lease_token IS NULL AND lease_until IS NULL) OR (lease_token IS NOT NULL AND lease_until IS NOT NULL)),
 FOREIGN KEY(tenant_id,agent_id) REFERENCES agents(tenant_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_agent_sync_due ON agent_sync_checkpoints(next_poll_at,lease_until,tenant_id,agent_id);
