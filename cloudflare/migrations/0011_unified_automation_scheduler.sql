-- Global development/automation control plane. This table is not tenant data.
-- It records work items only; it never grants permission to merge or deploy.
CREATE TABLE IF NOT EXISTS automation_tasks (
  id TEXT PRIMARY KEY,
  task_key TEXT NOT NULL UNIQUE,
  lane TEXT NOT NULL CHECK (lane IN (
    'agent_interconnect',
    'security_permissions',
    'billing_operations',
    'platform_operations',
    'quality_infrastructure'
  )),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN (
    'blocked', 'ready', 'leased', 'completed', 'failed', 'cancelled'
  )),
  priority INTEGER NOT NULL DEFAULT 50 CHECK (priority BETWEEN 0 AND 100),
  dependency_keys_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(dependency_keys_json)),
  payload_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload_json)),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 12),
  available_at INTEGER NOT NULL,
  lease_owner TEXT,
  lease_token TEXT,
  lease_expires_at INTEGER,
  last_error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER,
  CHECK (
    (status = 'leased' AND lease_owner IS NOT NULL AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR
    (status != 'leased' AND lease_owner IS NULL AND lease_token IS NULL AND lease_expires_at IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_automation_tasks_ready
  ON automation_tasks(status, available_at, priority DESC, created_at, id);
CREATE INDEX IF NOT EXISTS idx_automation_tasks_lane_status
  ON automation_tasks(lane, status, priority DESC, created_at);
