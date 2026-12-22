-- Persist the remote A2A Task identity so retries poll tasks/get instead of
-- submitting a duplicate message/send request after a local execution retry.
ALTER TABLE a2a_tasks ADD COLUMN remote_task_id TEXT;
CREATE INDEX IF NOT EXISTS idx_a2a_tasks_remote_task
  ON a2a_tasks(tenant_id, target_agent_id, remote_task_id)
  WHERE remote_task_id IS NOT NULL;
