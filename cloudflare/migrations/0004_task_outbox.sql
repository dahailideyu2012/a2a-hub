-- Durable dispatch outbox for A2A task execution.
CREATE TABLE IF NOT EXISTS task_outbox (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','dispatching','dispatched','dead')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at INTEGER NOT NULL,
  lease_until INTEGER,
  dispatched_at INTEGER,
  last_error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (tenant_id, task_id),
  FOREIGN KEY (tenant_id, task_id) REFERENCES a2a_tasks(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_task_outbox_due
  ON task_outbox(status, next_attempt_at, created_at);
