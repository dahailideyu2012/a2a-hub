CREATE TABLE IF NOT EXISTS billing_event_ordering (
 id TEXT PRIMARY KEY, provider TEXT NOT NULL, provider_event_id TEXT NOT NULL,
 tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 subscription_id TEXT NOT NULL, event_type TEXT NOT NULL,
 provider_created_at INTEGER NOT NULL CHECK(provider_created_at>0), received_at INTEGER NOT NULL,
 payload_digest TEXT NOT NULL DEFAULT '', UNIQUE(provider,provider_event_id),
 FOREIGN KEY(tenant_id,subscription_id) REFERENCES subscriptions(tenant_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_billing_event_ordering_subscription ON billing_event_ordering(tenant_id,subscription_id,provider_created_at DESC,id DESC);
