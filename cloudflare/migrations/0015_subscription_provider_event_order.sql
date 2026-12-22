-- Preserve provider-side event ordering so delayed webhooks cannot regress
-- a newer tenant subscription state.
ALTER TABLE subscriptions ADD COLUMN provider_event_created_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_subscriptions_provider_event_order
  ON subscriptions(tenant_id,provider,provider_subscription_id,provider_event_created_at DESC);
