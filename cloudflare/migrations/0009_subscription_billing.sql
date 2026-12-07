-- Subscription lifecycle and immutable invoice snapshots (D1/SQLite compatible).
CREATE TABLE IF NOT EXISTS plan_catalog (
  plan_code TEXT PRIMARY KEY,
  included_units INTEGER NOT NULL CHECK (included_units >= 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
INSERT OR IGNORE INTO plan_catalog(plan_code,included_units,active,created_at,updated_at)
VALUES ('free',1000,1,0,0),('pro',100000,1,0,0),('business',1000000,1,0,0);

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  plan_code TEXT NOT NULL REFERENCES plan_catalog(plan_code),
  status TEXT NOT NULL CHECK (status IN ('incomplete','trialing','active','past_due','canceled','unpaid')),
  provider TEXT NOT NULL,
  provider_subscription_id TEXT NOT NULL,
  current_period_start INTEGER,
  current_period_end INTEGER,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0 CHECK (cancel_at_period_end IN (0,1)),
  canceled_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(provider,provider_subscription_id),
  UNIQUE(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS idx_subscriptions_tenant_status
  ON subscriptions(tenant_id,status,updated_at DESC);

CREATE TABLE IF NOT EXISTS billing_invoices (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  subscription_id TEXT,
  provider TEXT NOT NULL,
  provider_invoice_id TEXT NOT NULL,
  invoice_number TEXT,
  status TEXT NOT NULL CHECK (status IN ('draft','open','paid','void','uncollectible')),
  currency TEXT NOT NULL CHECK (length(currency)=3),
  amount_due INTEGER NOT NULL CHECK (amount_due >= 0),
  amount_paid INTEGER NOT NULL CHECK (amount_paid >= 0),
  period_start INTEGER,
  period_end INTEGER,
  issued_at INTEGER,
  paid_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE(provider,provider_invoice_id),
  FOREIGN KEY(tenant_id,subscription_id) REFERENCES subscriptions(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS idx_billing_invoices_tenant_created
  ON billing_invoices(tenant_id,created_at DESC,id DESC);

CREATE TABLE IF NOT EXISTS billing_provider_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  provider_event_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  payload_digest TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','rejected')),
  rejection_code TEXT,
  received_at INTEGER NOT NULL,
  processed_at INTEGER,
  UNIQUE(provider,provider_event_id)
);
