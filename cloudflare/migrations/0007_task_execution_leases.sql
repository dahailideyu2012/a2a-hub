-- A task execution lease lets the scheduler recover work after a handler
-- terminates without returning an acknowledgement to Cloudflare Queues.
ALTER TABLE a2a_tasks ADD COLUMN execution_attempts INTEGER NOT NULL DEFAULT 0 CHECK (execution_attempts >= 0);
ALTER TABLE a2a_tasks ADD COLUMN execution_lease_until INTEGER;
ALTER TABLE a2a_tasks ADD COLUMN execution_lease_token TEXT;

CREATE INDEX IF NOT EXISTS idx_a2a_tasks_execution_lease
  ON a2a_tasks(status, execution_lease_until);

-- Existing working tasks predate lease fields; make them immediately recoverable.
UPDATE a2a_tasks SET execution_attempts=1,execution_lease_until=0 WHERE status='working' AND execution_lease_until IS NULL;
