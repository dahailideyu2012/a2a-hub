CREATE TABLE IF NOT EXISTS tenant_authorization_audit (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 actor_key_id TEXT, action TEXT NOT NULL, resource_type TEXT NOT NULL, resource_id TEXT,
 outcome TEXT NOT NULL CHECK(outcome IN ('allowed','denied')), reason TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tenant_auth_audit_tenant_time ON tenant_authorization_audit(tenant_id,created_at DESC,id DESC);
CREATE TRIGGER IF NOT EXISTS trg_tenant_auth_audit_no_update BEFORE UPDATE ON tenant_authorization_audit BEGIN SELECT RAISE(ABORT,'authorization audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS trg_tenant_auth_audit_no_delete BEFORE DELETE ON tenant_authorization_audit BEGIN SELECT RAISE(ABORT,'authorization audit is append-only'); END;
