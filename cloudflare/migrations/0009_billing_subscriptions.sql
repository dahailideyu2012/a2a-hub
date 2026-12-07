CREATE TABLE IF NOT EXISTS subscriptions (
 id TEXT PRIMARY KEY,
 tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 plan_code TEXT NOT NULL CHECK(plan_code IN ('free','pro','business')),
 status TEXT NOT NULL CHECK(status IN ('trialing','active','past_due','canceled','incomplete')),
 provider TEXT NOT NULL,
 provider_customer_id TEXT,
 provider_subscription_id TEXT,
 current_period_start INTEGER,
 current_period_end INTEGER,
 cancel_at_period_end INTEGER NOT NULL DEFAULT 0 CHECK(cancel_at_period_end IN (0,1)),
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 UNIQUE(provider,provider_subscription_id)
);
CREATE INDEX IF NOT EXISTS idx_subscriptions_tenant_status ON subscriptions(tenant_id,status,created_at DESC);
CREATE TABLE IF NOT EXISTS billing_events (
 id TEXT PRIMARY KEY,
 provider TEXT NOT NULL,
 provider_event_id TEXT NOT NULL,
 tenant_id TEXT REFERENCES tenants(id) ON DELETE SET NULL,
 event_type TEXT NOT NULL,
 payload_digest TEXT NOT NULL,
 processed_at INTEGER NOT NULL,
 UNIQUE(provider,provider_event_id)
);
CREATE INDEX IF NOT EXISTS idx_billing_events_tenant_time ON billing_events(tenant_id,processed_at DESC);
