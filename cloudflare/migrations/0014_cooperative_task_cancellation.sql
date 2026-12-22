-- Cooperative cancellation marker for tasks already dispatched to an Agent.
-- The executor observes this flag and aborts its outbound request where supported.
ALTER TABLE a2a_tasks ADD COLUMN cancel_requested_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_a2a_tasks_cancel_requested
  ON a2a_tasks(status,cancel_requested_at)
  WHERE cancel_requested_at IS NOT NULL;
