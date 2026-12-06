-- Tenant-scoped A2A task lifecycle and idempotent submission.
CREATE TABLE IF NOT EXISTS a2a_tasks (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  context_id TEXT NOT NULL,
  initiator_agent_id TEXT NOT NULL,
  target_agent_id TEXT,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('submitted','working','input_required','completed','failed','canceled')),
  task_json TEXT NOT NULL,
  result_json TEXT,
  error_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, initiator_agent_id) REFERENCES agents(tenant_id, id),
  FOREIGN KEY (tenant_id, target_agent_id) REFERENCES agents(tenant_id, id)
);
CREATE INDEX IF NOT EXISTS idx_a2a_tasks_tenant_context_updated
  ON a2a_tasks(tenant_id, context_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_a2a_tasks_tenant_status_updated
  ON a2a_tasks(tenant_id, status, updated_at DESC);
