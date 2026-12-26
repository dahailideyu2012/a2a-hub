CREATE TABLE IF NOT EXISTS platform_coordinator_leases (
 coordinator_key TEXT PRIMARY KEY, owner_id TEXT, lease_token TEXT,
 generation INTEGER NOT NULL DEFAULT 0 CHECK(generation>=0), acquired_at INTEGER,
 expires_at INTEGER NOT NULL DEFAULT 0 CHECK(expires_at>=0), max_until INTEGER, updated_at INTEGER NOT NULL,
 CHECK((owner_id IS NULL AND lease_token IS NULL) OR (owner_id IS NOT NULL AND lease_token IS NOT NULL)),
 CHECK(max_until IS NULL OR expires_at<=max_until)
);
CREATE INDEX IF NOT EXISTS idx_platform_coordinator_lease_expiry ON platform_coordinator_leases(expires_at,coordinator_key);
CREATE TABLE IF NOT EXISTS platform_scheduler_alarms (
 alarm_key TEXT PRIMARY KEY, generation INTEGER NOT NULL CHECK(generation>0),
 scheduled_at INTEGER NOT NULL CHECK(scheduled_at>=0),
 status TEXT NOT NULL CHECK(status IN ('scheduled','fired','cancelled')),
 payload_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(payload_json)),
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, fired_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_platform_scheduler_alarms_due ON platform_scheduler_alarms(status,scheduled_at,alarm_key);
