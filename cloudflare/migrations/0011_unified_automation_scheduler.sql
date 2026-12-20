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

-- Bootstrap one gap-inventory task per development lane. These are planning
-- tasks, not permission to change code, merge PRs, or deploy production.
INSERT OR IGNORE INTO automation_tasks(
  id,task_key,lane,title,description,status,priority,dependency_keys_json,payload_json,
  max_attempts,available_at,created_at,updated_at
) VALUES
(
  lower(hex(randomblob(16))),'LANE-A2A-INV-001','agent_interconnect',
  'Inventory Agent interconnect gaps',
  'Map current A2A protocol, Agent discovery, task lifecycle, remote polling and callback behavior against the product requirements. Record existing coverage before proposing implementation.',
  'ready',100,'[]',
  '{"deliverable":"gap register with source references, missing behavior, dependencies, acceptance tests and estimated batch boundaries","no_duplicate_work":true}',
  3,unixepoch(),unixepoch(),unixepoch()
),
(
  lower(hex(randomblob(16))),'LANE-SEC-INV-001','security_permissions',
  'Inventory security and permission gaps',
  'Map API-key lifecycle, tenant isolation, scopes, authorization boundaries, audit integrity and abuse controls. Verify existing behavior and identify only evidence-backed gaps.',
  'ready',100,'[]',
  '{"deliverable":"security matrix with threat, code reference, test evidence, severity, dependencies and remediation acceptance criteria","no_duplicate_work":true}',
  3,unixepoch(),unixepoch(),unixepoch()
),
(
  lower(hex(randomblob(16))),'LANE-BILL-INV-001','billing_operations',
  'Inventory billing and metering gaps',
  'Map plans, entitlements, subscriptions, usage metering, invoices, provider webhooks and reconciliation. Separate implemented, partially implemented and missing behavior.',
  'ready',100,'[]',
  '{"deliverable":"commercial lifecycle matrix with code references, idempotency risks, reconciliation cases, dependencies and acceptance criteria","no_duplicate_work":true}',
  3,unixepoch(),unixepoch(),unixepoch()
),
(
  lower(hex(randomblob(16))),'LANE-OPS-INV-001','platform_operations',
  'Inventory platform operations gaps',
  'Map tenant administration, configuration, observability, readiness, incident recovery, support operations and deployment safety. Do not change production configuration.',
  'ready',100,'[]',
  '{"deliverable":"operations gap register with owner boundary, operational risks, source references, runbook needs and acceptance criteria","no_duplicate_work":true}',
  3,unixepoch(),unixepoch(),unixepoch()
),
(
  lower(hex(randomblob(16))),'LANE-QA-INV-001','quality_infrastructure',
  'Inventory automated acceptance gaps',
  'Map CI matrices, exact-head checks, true-SQLite probes, archive/tree/byte parity, test flakiness, retry policy and independent WorkBuddy acceptance evidence.',
  'ready',100,'[]',
  '{"deliverable":"acceptance coverage matrix, automation candidates, failure-repair loop and explicit human-only merge/deploy gates","no_duplicate_work":true}',
  3,unixepoch(),unixepoch(),unixepoch()
);
