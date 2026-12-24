ALTER TABLE automation_tasks ADD COLUMN lease_generation INTEGER NOT NULL DEFAULT 0 CHECK (lease_generation >= 0);
CREATE INDEX IF NOT EXISTS idx_automation_tasks_lease_generation
  ON automation_tasks(status,lease_expires_at,lease_generation);
