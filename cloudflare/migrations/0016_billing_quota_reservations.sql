CREATE TABLE IF NOT EXISTS billing_quota_buckets (
 tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 period_start INTEGER NOT NULL CHECK(period_start>=0), period_end INTEGER NOT NULL CHECK(period_end>period_start),
 included_units INTEGER NOT NULL CHECK(included_units>=0), reserved_units INTEGER NOT NULL DEFAULT 0 CHECK(reserved_units>=0),
 consumed_units INTEGER NOT NULL DEFAULT 0 CHECK(consumed_units>=0), updated_at INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,period_start), CHECK(reserved_units+consumed_units<=included_units)
);
CREATE TABLE IF NOT EXISTS billing_quota_reservations (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, request_key TEXT NOT NULL, period_start INTEGER NOT NULL,
 units INTEGER NOT NULL CHECK(units>0), status TEXT NOT NULL CHECK(status IN ('reserved','consumed','released')),
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(tenant_id,request_key),
 FOREIGN KEY(tenant_id,period_start) REFERENCES billing_quota_buckets(tenant_id,period_start) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_billing_reservations_period_status ON billing_quota_reservations(tenant_id,period_start,status);
CREATE TABLE IF NOT EXISTS billing_usage_ledger (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, request_key TEXT NOT NULL, event_type TEXT NOT NULL,
 units INTEGER NOT NULL CHECK(units>0), period_start INTEGER NOT NULL, period_end INTEGER NOT NULL CHECK(period_end>period_start),
 payload_digest TEXT NOT NULL CHECK(length(payload_digest)=64 AND payload_digest NOT GLOB '*[^0-9a-f]*'),
 occurred_at INTEGER NOT NULL, recorded_at INTEGER NOT NULL CHECK(recorded_at>=occurred_at),
 UNIQUE(tenant_id,request_key),
 FOREIGN KEY(tenant_id,period_start) REFERENCES billing_quota_buckets(tenant_id,period_start) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_billing_usage_ledger_period ON billing_usage_ledger(tenant_id,period_start,occurred_at DESC);
CREATE TRIGGER IF NOT EXISTS trg_billing_usage_ledger_no_update BEFORE UPDATE ON billing_usage_ledger BEGIN SELECT RAISE(ABORT,'billing usage ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS trg_billing_usage_ledger_no_delete BEFORE DELETE ON billing_usage_ledger BEGIN SELECT RAISE(ABORT,'billing usage ledger is append-only'); END;
