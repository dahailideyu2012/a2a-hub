-- Tenant-fenced immutable history for remote Agent capability snapshots.
CREATE TABLE IF NOT EXISTS agent_capability_revisions (
  tenant_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  digest TEXT NOT NULL CHECK (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  capabilities_json TEXT NOT NULL CHECK (json_valid(capabilities_json)),
  observed_at INTEGER NOT NULL CHECK (observed_at >= 0),
  expires_at INTEGER NOT NULL CHECK (expires_at > observed_at),
  created_at INTEGER NOT NULL CHECK (created_at >= observed_at),
  PRIMARY KEY (tenant_id, agent_id, revision),
  FOREIGN KEY (tenant_id, agent_id) REFERENCES agents(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_agent_capability_revisions_latest
  ON agent_capability_revisions(tenant_id, agent_id, revision DESC);
