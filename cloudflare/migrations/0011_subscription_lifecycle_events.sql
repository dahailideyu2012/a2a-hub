-- Canonical subscription lifecycle events for the invoice-backed subscription schema.
CREATE TABLE IF NOT EXISTS subscription_lifecycle_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  subscription_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('subscription.cancellation_scheduled')),
  from_status TEXT NOT NULL,
  to_status TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','rejected')),
  rejection_code TEXT,
  occurred_at INTEGER NOT NULL,
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, subscription_id) REFERENCES subscriptions(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_subscription_lifecycle_events_tenant_time
  ON subscription_lifecycle_events(tenant_id, occurred_at DESC, id DESC);
