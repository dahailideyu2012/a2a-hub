CREATE TABLE IF NOT EXISTS platform_scheduler_runs (
 run_id TEXT PRIMARY KEY, coordinator_key TEXT NOT NULL, coordinator_generation INTEGER NOT NULL CHECK(coordinator_generation>0),
 lane TEXT NOT NULL CHECK(lane IN ('agent_interconnect','security_permissions','billing_operations','platform_operations','quality_infrastructure')),
 status TEXT NOT NULL CHECK(status IN ('running','completed','failed')),
 started_at INTEGER NOT NULL CHECK(started_at>=0), completed_at INTEGER,
 claimed_count INTEGER NOT NULL DEFAULT 0 CHECK(claimed_count>=0),
 completed_count INTEGER NOT NULL DEFAULT 0 CHECK(completed_count>=0),
 retried_count INTEGER NOT NULL DEFAULT 0 CHECK(retried_count>=0),
 failed_count INTEGER NOT NULL DEFAULT 0 CHECK(failed_count>=0),
 error_code TEXT, summary_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(summary_json)),
 UNIQUE(coordinator_key,coordinator_generation,lane)
);
CREATE INDEX IF NOT EXISTS idx_platform_scheduler_runs_lane_time ON platform_scheduler_runs(lane,started_at DESC);
CREATE INDEX IF NOT EXISTS idx_platform_scheduler_runs_status_time ON platform_scheduler_runs(status,started_at);
CREATE TRIGGER IF NOT EXISTS trg_platform_scheduler_run_finalize_once
BEFORE UPDATE ON platform_scheduler_runs
WHEN OLD.status!='running' OR NEW.status NOT IN ('completed','failed')
BEGIN SELECT RAISE(ABORT,'scheduler run can only be finalized once'); END;
CREATE TRIGGER IF NOT EXISTS trg_platform_scheduler_run_no_delete
BEFORE DELETE ON platform_scheduler_runs BEGIN SELECT RAISE(ABORT,'scheduler run history is append-only'); END;
