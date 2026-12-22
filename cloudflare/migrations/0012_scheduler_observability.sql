-- Operational visibility for the five-lane scheduler and immutable PR acceptance evidence.
CREATE TABLE IF NOT EXISTS automation_task_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES automation_tasks(id) ON DELETE CASCADE,
  task_key TEXT NOT NULL,
  lane TEXT NOT NULL CHECK (lane IN ('agent_interconnect','security_permissions','billing_operations','platform_operations','quality_infrastructure')),
  attempt_no INTEGER NOT NULL CHECK (attempt_no > 0),
  outcome TEXT NOT NULL CHECK (outcome IN ('completed','retry_scheduled','terminal_failure','lease_expired')),
  error_code TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  retry_at INTEGER,
  UNIQUE(task_id,attempt_no)
);
CREATE INDEX IF NOT EXISTS idx_automation_attempts_lane_time ON automation_task_attempts(lane,finished_at DESC);
CREATE TRIGGER IF NOT EXISTS trg_automation_attempt_history
AFTER UPDATE OF status ON automation_tasks
WHEN OLD.status='leased' AND NEW.status IN ('ready','completed','failed')
BEGIN
  INSERT OR IGNORE INTO automation_task_attempts(
    task_id,task_key,lane,attempt_no,outcome,error_code,started_at,finished_at,retry_at
  ) VALUES(
    NEW.id,NEW.task_key,NEW.lane,OLD.attempt_count,
    CASE
      WHEN NEW.status='completed' THEN 'completed'
      WHEN NEW.status='failed' AND NEW.last_error_code='scheduler_lease_expired' THEN 'lease_expired'
      WHEN NEW.status='failed' THEN 'terminal_failure'
      ELSE 'retry_scheduled'
    END,
    NEW.last_error_code,OLD.updated_at,NEW.updated_at,
    CASE WHEN NEW.status='ready' THEN NEW.available_at ELSE NULL END
  );
END;

CREATE TABLE IF NOT EXISTS scheduler_alerts (
  alert_key TEXT PRIMARY KEY,
  lane TEXT NOT NULL CHECK (lane IN ('agent_interconnect','security_permissions','billing_operations','platform_operations','quality_infrastructure')),
  alert_type TEXT NOT NULL CHECK (alert_type IN ('backlog_high','oldest_ready_high','expired_leases','retry_spike','terminal_failures')),
  severity TEXT NOT NULL CHECK (severity IN ('warning','critical')),
  state TEXT NOT NULL CHECK (state IN ('open','resolved')),
  current_value INTEGER NOT NULL,
  threshold_value INTEGER NOT NULL,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  occurrences INTEGER NOT NULL DEFAULT 1,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_scheduler_alerts_state_time ON scheduler_alerts(state,last_seen_at DESC);
CREATE TABLE IF NOT EXISTS scheduler_alert_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  alert_key TEXT NOT NULL,
  lane TEXT NOT NULL,
  alert_type TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('opened','updated','resolved')),
  current_value INTEGER NOT NULL,
  threshold_value INTEGER NOT NULL,
  occurred_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_scheduler_alert_events_key_time ON scheduler_alert_events(alert_key,occurred_at DESC);

CREATE TABLE IF NOT EXISTS acceptance_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pr_number INTEGER NOT NULL CHECK (pr_number > 0),
  head_sha TEXT NOT NULL CHECK (length(head_sha)=40),
  base_sha TEXT NOT NULL CHECK (length(base_sha)=40),
  python_ci_status TEXT NOT NULL CHECK (python_ci_status IN ('success','failure','queued','in_progress','cancelled','missing')),
  js_ci_status TEXT NOT NULL CHECK (js_ci_status IN ('success','failure','queued','in_progress','cancelled','missing')),
  safety_guard_status TEXT NOT NULL CHECK (safety_guard_status IN ('success','failure','queued','in_progress','cancelled','missing')),
  workbuddy_status TEXT NOT NULL CHECK (workbuddy_status IN ('accepted','blocked','rejected','pending','missing')),
  workbuddy_comment_id TEXT,
  checked_at INTEGER NOT NULL,
  accepted_at INTEGER,
  final_status TEXT NOT NULL CHECK (final_status IN ('ACCEPT','BLOCKED','REJECTED')),
  details_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details_json)),
  CHECK ((final_status='ACCEPT' AND python_ci_status='success' AND js_ci_status='success' AND safety_guard_status='success' AND workbuddy_status='accepted' AND accepted_at IS NOT NULL)
      OR final_status!='ACCEPT')
);
CREATE INDEX IF NOT EXISTS idx_acceptance_evidence_pr_time ON acceptance_evidence(pr_number,checked_at DESC);
CREATE INDEX IF NOT EXISTS idx_acceptance_evidence_head ON acceptance_evidence(pr_number,head_sha,checked_at DESC);
CREATE TRIGGER IF NOT EXISTS trg_acceptance_evidence_no_update BEFORE UPDATE ON acceptance_evidence BEGIN SELECT RAISE(ABORT,'acceptance evidence is append-only'); END;
CREATE TRIGGER IF NOT EXISTS trg_acceptance_evidence_no_delete BEFORE DELETE ON acceptance_evidence BEGIN SELECT RAISE(ABORT,'acceptance evidence is append-only'); END;
