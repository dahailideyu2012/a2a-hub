CREATE TABLE IF NOT EXISTS audit_events (
 id TEXT PRIMARY KEY,
 tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 actor_type TEXT NOT NULL CHECK(actor_type IN ('tenant','api_key','agent','system','provider')),
 actor_id TEXT,
 action TEXT NOT NULL,
 resource_type TEXT NOT NULL,
 resource_id TEXT,
 outcome TEXT NOT NULL CHECK(outcome IN ('success','denied','failure')),
 metadata_json TEXT NOT NULL DEFAULT '{}',
 occurred_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_events_tenant_id ON audit_events(tenant_id,id);
CREATE INDEX IF NOT EXISTS idx_audit_events_tenant_action_time ON audit_events(tenant_id,action,occurred_at DESC);
