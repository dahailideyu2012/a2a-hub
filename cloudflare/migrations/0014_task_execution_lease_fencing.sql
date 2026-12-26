-- Durable generation fencing and deadline bounds for A2A task execution.
ALTER TABLE a2a_tasks ADD COLUMN execution_lease_generation INTEGER NOT NULL DEFAULT 0 CHECK (execution_lease_generation >= 0);
ALTER TABLE a2a_tasks ADD COLUMN execution_lease_max_until INTEGER;
ALTER TABLE a2a_tasks ADD COLUMN task_deadline_at INTEGER;
ALTER TABLE a2a_tasks ADD COLUMN execution_max_attempts INTEGER NOT NULL DEFAULT 8 CHECK (execution_max_attempts BETWEEN 1 AND 32);
CREATE INDEX IF NOT EXISTS idx_a2a_tasks_deadline_lease_generation
  ON a2a_tasks(status, task_deadline_at, execution_lease_until, execution_lease_generation);
