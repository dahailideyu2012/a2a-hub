CREATE TABLE IF NOT EXISTS billing_reconciliation_runs (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 provider TEXT NOT NULL, period_start INTEGER NOT NULL CHECK(period_start>=0),
 period_end INTEGER NOT NULL CHECK(period_end>period_start), source_digest TEXT NOT NULL CHECK(length(source_digest)=64 AND source_digest NOT GLOB '*[^0-9a-f]*'),
 status TEXT NOT NULL CHECK(status IN ('running','completed','failed')),
 matched_count INTEGER NOT NULL DEFAULT 0 CHECK(matched_count>=0), variance_count INTEGER NOT NULL DEFAULT 0 CHECK(variance_count>=0),
 missing_count INTEGER NOT NULL DEFAULT 0 CHECK(missing_count>=0), created_at INTEGER NOT NULL, completed_at INTEGER,
 UNIQUE(tenant_id,provider,period_start,source_digest), UNIQUE(tenant_id,id)
);
CREATE INDEX IF NOT EXISTS idx_billing_reconciliation_tenant_period ON billing_reconciliation_runs(tenant_id,period_start DESC,created_at DESC);
CREATE TABLE IF NOT EXISTS billing_reconciliation_items (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, run_id TEXT NOT NULL, provider_invoice_id TEXT NOT NULL,
 currency TEXT NOT NULL CHECK(length(currency)=3), internal_amount INTEGER NOT NULL CHECK(internal_amount>=0),
 provider_amount INTEGER NOT NULL CHECK(provider_amount>=0), difference_amount INTEGER NOT NULL,
 outcome TEXT NOT NULL CHECK(outcome IN ('matched','variance','missing_internal','missing_provider')),
 details_digest TEXT NOT NULL CHECK(length(details_digest)=64 AND details_digest NOT GLOB '*[^0-9a-f]*'),
 created_at INTEGER NOT NULL, UNIQUE(tenant_id,run_id,provider_invoice_id),
 FOREIGN KEY(tenant_id,run_id) REFERENCES billing_reconciliation_runs(tenant_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_billing_reconciliation_items_run ON billing_reconciliation_items(tenant_id,run_id,outcome);
CREATE TRIGGER IF NOT EXISTS trg_billing_reconciliation_items_no_update BEFORE UPDATE ON billing_reconciliation_items BEGIN SELECT RAISE(ABORT,'reconciliation evidence is append-only'); END;
CREATE TRIGGER IF NOT EXISTS trg_billing_reconciliation_items_no_delete BEFORE DELETE ON billing_reconciliation_items BEGIN SELECT RAISE(ABORT,'reconciliation evidence is append-only'); END;
