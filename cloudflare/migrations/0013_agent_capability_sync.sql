ALTER TABLE agents ADD COLUMN remote_capability_revision INTEGER NOT NULL DEFAULT 0 CHECK (remote_capability_revision >= 0);
ALTER TABLE agents ADD COLUMN remote_capabilities_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(remote_capabilities_json));
ALTER TABLE agents ADD COLUMN remote_capability_synced_at INTEGER;
ALTER TABLE agents ADD COLUMN remote_capability_etag TEXT;

CREATE TABLE IF NOT EXISTS agent_capability_sync_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision > 0),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  removed_ids_json TEXT NOT NULL CHECK (json_valid(removed_ids_json)),
  synced_at INTEGER NOT NULL,
  UNIQUE(tenant_id, agent_id, revision)
);
CREATE INDEX IF NOT EXISTS idx_agent_capability_sync_agent_revision
  ON agent_capability_sync_events(tenant_id, agent_id, revision DESC);
