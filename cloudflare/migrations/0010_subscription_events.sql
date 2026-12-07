-- Add lifecycle events to the canonical subscription schema from migration 0009.
-- This migration intentionally does not recreate or alter subscriptions.
CREATE TABLE IF NOT EXISTS subscription_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  subscription_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('subscription.cancellation_scheduled')),
  from_status TEXT NOT NULL CHECK (from_status IN ('incomplete','trialing','active','past_due','canceled','unpaid')),
  to_status TEXT NOT NULL CHECK (to_status IN ('incomplete','trialing','active','past_due','canceled','unpaid')),
  idempotency_key TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, subscription_id)
    REFERENCES subscriptions(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_subscription_events_tenant_time
  ON subscription_events(tenant_id, occurred_at DESC, id DESC);
