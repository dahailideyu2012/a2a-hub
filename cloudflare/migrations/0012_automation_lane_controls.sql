-- Persisted operator pause controls for the five internal scheduler lanes.
-- Pausing blocks new claims only; existing leases are not revoked.
CREATE TABLE IF NOT EXISTS automation_lane_controls (
  lane TEXT PRIMARY KEY CHECK (lane IN (
    'agent_interconnect',
    'security_permissions',
    'billing_operations',
    'platform_operations',
    'quality_infrastructure'
  )),
  is_paused INTEGER NOT NULL DEFAULT 0 CHECK (is_paused IN (0,1)),
  reason TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 240),
  updated_at INTEGER NOT NULL
);
INSERT OR IGNORE INTO automation_lane_controls(lane,is_paused,reason,updated_at)
VALUES
  ('agent_interconnect',0,'',unixepoch()),
  ('security_permissions',0,'',unixepoch()),
  ('billing_operations',0,'',unixepoch()),
  ('platform_operations',0,'',unixepoch()),
  ('quality_infrastructure',0,'',unixepoch());
